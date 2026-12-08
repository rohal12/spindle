// @vitest-environment happy-dom
import { hasOwn } from '../../src/utils/namespace';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { current, isDraft, produce } from 'immer';
import { useStoryStore } from '../../src/store';
import {
  executeMutation,
  getActiveMutationScope,
} from '../../src/execute-mutation';
import { installStoryAPI } from '../../src/story-api';
import type { StoryData, Passage } from '../../src/parser';

import { clearRegistry, registerClass } from '../../src/class-registry';

const passage: Passage = {
  pid: 1,
  name: 'Start',
  tags: [],
  metadata: {},
  content: '',
};

const storyData: StoryData = {
  name: 'Test',
  startNode: 1,
  ifid: 'test',
  format: 'spindle',
  formatVersion: '0.1.0',
  passages: new Map([['Start', passage]]),
  passagesById: new Map([[1, passage]]),
  userCSS: '',
  userScript: '',
};

const run = (code: string) => executeMutation(code, {}, () => {});
const vars = () => useStoryStore.getState().variables as Record<string, any>;

function init(variables: Record<string, unknown>) {
  useStoryStore.getState().init(storyData, variables, {});
  installStoryAPI();
}

describe('references kept by mutation commits', () => {
  describe('symbol-keyed mutations (#810)', () => {
    const score = Symbol.for('score');
    const extra = Symbol.for('extra');

    it('makes Immer finalize drafts held under symbol keys', () => {
      // Immer skips symbol keys unless strict iteration is on, which leaves
      // a revoked draft in the result; the store module turns it on
      const base = { other: { n: 0 }, cache: {} };
      const next = produce(base, (draft) => {
        draft.other.n = 1;
        draft.cache = { [score]: draft.other };
        expect(isDraft((current(draft).cache as never)[score])).toBe(false);
      });
      const held = (next.cache as Record<symbol, unknown>)[score];
      expect(isDraft(held)).toBe(false);
      expect(held).toBe(next.other);
      expect(held).toEqual({ n: 1 });
    });
    const operations = [
      ['update', '[Symbol.for("score")] = 2', { [score]: 2 }],
      ['add', '[Symbol.for("extra")] = 3', { [score]: 0, [extra]: 3 }],
      ['delete', '', {}],
    ] as const;

    it.each(operations)(
      'commits symbol %s in every mutable scope',
      (_, op, expected) => {
        for (const sigil of ['%', '_', '@']) {
          useStoryStore.getState().init(
            storyData,
            {},
            {
              cache: { label: 'before', [score]: 0 },
            },
          );
          useStoryStore.getState().setTemporary('cache', {
            label: 'before',
            [score]: 0,
          });
          const locals = { cache: { label: 'before', [score]: 0 } };
          const code = op
            ? `${sigil}cache${op}`
            : `delete ${sigil}cache[Symbol.for("score")]`;
          executeMutation(code, locals, (key, value) => {
            Object.assign(locals, { [key]: value });
          });
          const after =
            sigil === '@'
              ? locals.cache
              : useStoryStore.getState()[
                  sigil === '%' ? 'transient' : 'temporary'
                ].cache;
          expect(after).toEqual({ label: 'before', ...expected });
        }
      },
    );

    it('keeps symbol fields while committing mixed and nested changes', () => {
      useStoryStore.getState().init(
        storyData,
        {},
        {
          cache: { label: 'before', child: { [score]: { n: 0 } } },
        },
      );
      run('%cache.label = "after"; %cache.child[Symbol.for("score")].n = 2');
      expect(useStoryStore.getState().transient.cache).toEqual({
        label: 'after',
        child: { [score]: { n: 2 } },
      });
    });

    it('preserves symbol changes across interleaved Story.set commits', () => {
      useStoryStore.getState().init(
        storyData,
        {},
        {
          cache: { label: 'before', [score]: 0 },
        },
      );
      installStoryAPI();
      run(
        '%cache[Symbol.for("score")] = 2; ' +
          'Story.set("%cache.label", "after"); ' +
          '%cache[Symbol.for("extra")] = 3; ' +
          'delete %cache[Symbol.for("score")]',
      );
      expect(useStoryStore.getState().transient.cache).toEqual({
        label: 'after',
        [extra]: 3,
      });
    });

    it.each(['%', '_', '@'])(
      'commits equal-content symbol reference assignments in %s scope',
      (sigil) => {
        const initial = () => ({
          other: { n: 0 },
          cache: { [score]: { n: 0 } },
        });
        useStoryStore.getState().init(storyData, {}, initial());
        for (const [key, value] of Object.entries(initial()))
          useStoryStore.getState().setTemporary(key, value);
        const locals = initial();
        executeMutation(
          `${sigil}cache[Symbol.for("score")] = ${sigil}other`,
          locals,
          (key, value) => Object.assign(locals, { [key]: value }),
        );
        const after =
          sigil === '@'
            ? locals
            : useStoryStore.getState()[
                sigil === '%' ? 'transient' : 'temporary'
              ];
        expect((after.cache as typeof locals.cache)[score]).toBe(after.other);
      },
    );

    it('relinks symbol references when their object changes through a string path', () => {
      const child = { n: 0 };
      useStoryStore.getState().init(
        storyData,
        {},
        {
          cache: { child, [score]: child },
          other: { [extra]: child },
        },
      );
      run('%cache.child.n = 2');
      const { cache, other } = useStoryStore.getState().transient as {
        cache: { child: { n: number }; [score]: { n: number } };
        other: { [extra]: { n: number } };
      };
      expect(cache.child.n).toBe(2);
      expect(cache[score]).toBe(cache.child);
      expect(other[extra]).toBe(cache.child);
    });

    it('commits reference changes between fields held only by symbols', () => {
      useStoryStore.getState().init(
        storyData,
        {},
        {
          cache: { [score]: { n: 0 }, [extra]: { n: 0 } },
        },
      );
      run('%cache[Symbol.for("extra")] = %cache[Symbol.for("score")]');
      const cache = useStoryStore.getState().transient.cache as Record<
        symbol,
        unknown
      >;
      expect(cache[extra]).toBe(cache[score]);
    });

    it('retains symbol fields when an alias commit also writes a child path', () => {
      const first = { n: 0 };
      useStoryStore.getState().init(
        storyData,
        {},
        {
          a: first,
          cache: { child: { n: 1 }, [score]: first },
        },
      );
      run('%cache.child = %cache[Symbol.for("score")]');
      const { a, cache } = useStoryStore.getState().transient as {
        a: { n: number };
        cache: Record<string | symbol, unknown>;
      };
      expect(Object.getOwnPropertySymbols(cache)).toEqual([score]);
      expect(cache.child).toBe(a);
      expect(cache[score]).toBe(a);
    });

    it('commits equal-content reference swaps when symbol keys are reordered', () => {
      const a = { n: 0 };
      const b = { n: 0 };
      useStoryStore.getState().init(
        storyData,
        {},
        {
          a,
          b,
          cache: { [score]: a, [extra]: b },
        },
      );
      run(
        'delete %cache[Symbol.for("score")]; ' +
          'delete %cache[Symbol.for("extra")]; ' +
          '%cache[Symbol.for("extra")] = %a; ' +
          '%cache[Symbol.for("score")] = %b',
      );
      const after = useStoryStore.getState().transient as {
        a: { n: number };
        b: { n: number };
        cache: Record<symbol, unknown>;
      };
      expect(after.cache[score]).toBe(after.b);
      expect(after.cache[extra]).toBe(after.a);
      expect(Object.getOwnPropertySymbols(after.cache)).toEqual([extra, score]);
    });
  });

  it('commits a deep shared graph through pending writes (#568)', () => {
    let graph: Record<string, any> = { n: 1, other: 0 };
    for (let i = 0; i < 16; i++) graph = { left: graph, right: graph };
    init({ graph, marker: 0 });
    const leaf = `$graph${'.left'.repeat(16)}`;
    run(`${leaf}.n = 2; Story.set("marker", 1); ${leaf}.other = 3`);
    let node = vars().graph;
    for (let i = 0; i < 16; i++) {
      expect(node.left).toBe(node.right);
      node = node.left;
    }
    expect(node).toEqual({ n: 2, other: 3 });
    expect(vars().marker).toBe(1);
  });

  describe('alias-only assignments (#280)', () => {
    beforeEach(() => init({ a: { n: 1 }, b: { n: 1 } }));

    it('makes two variables one object even where content is equal', () => {
      run('$a = $b');
      expect(vars().a).toBe(vars().b);
      run('$a.n = 2');
      expect(vars().b.n).toBe(2);
    });

    it('keeps aliases made earlier when another variable is written', () => {
      run('$a = $b');
      run('$x = 1');
      expect(vars().a).toBe(vars().b);
    });

    it('separates an alias that is replaced by an equal copy', () => {
      run('$a = $b');
      run('$a = { n: 1 }');
      expect(vars().a).not.toBe(vars().b);
      run('$a.n = 5');
      expect(vars().b.n).toBe(1);
    });

    it('aliases an array to another equal array', () => {
      init({ a: [1], b: [1] });
      run('$a = $b');
      expect(vars().a).toBe(vars().b);
    });
  });

  describe('shared objects of one commit (#281)', () => {
    beforeEach(() => init({ a: [], b: [], marker: 0 }));

    it('keeps two variables one array across a pending commit', () => {
      run('$a = [1]; $b = $a; Story.set("marker", 1);');
      expect(vars().a).toBe(vars().b);
      run('$a[0] = 2');
      expect(vars().b[0]).toBe(2);
    });

    it('keeps them one array in a plain commit as well', () => {
      run('$a = [1]; $b = $a;');
      expect(vars().a).toBe(vars().b);
    });
  });

  describe('references to existing objects (#282)', () => {
    beforeEach(() => init({ a: { n: 1 }, other: { m: 1 } }));

    it('refers back to the existing root', () => {
      run('$a.self = $a');
      expect(vars().a.self).toBe(vars().a);
      run('$a.self.n = 2');
      expect(vars().a.n).toBe(2);
    });

    it('refers to another existing object', () => {
      run('$a.link = $other');
      expect(vars().a.link).toBe(vars().other);
    });

    it('refers back to the root in a pending commit', () => {
      run(
        '$a.self = $a; Story.set("other", { m: 2 }); _same = Story.get("a").self === Story.get("a")',
      );
      expect(vars().a.self).toBe(vars().a);
      expect(vars().other.m).toBe(2);
    });

    it('does not mistake a replaced object for an existing one', () => {
      run('$a = { n: 7 }; $other.copy = $a');
      expect(vars().other.copy).toBe(vars().a);
      expect(vars().a.n).toBe(7);
    });
  });

  describe('references through arrays (#298, #299)', () => {
    beforeEach(() =>
      init({ items: [{ n: 1 }, { n: 1 }], sel: { link: { n: 0 } } }),
    );

    it('links to an object held in an array', () => {
      run('$sel.link = $items[0]');
      expect(vars().sel.link).toBe(vars().items[0]);
      run('$sel.link.n = 2');
      expect(vars().items[0].n).toBe(2);
    });

    it('commits an element assigned from another with equal content', () => {
      run('$items[1] = $items[0]');
      expect(vars().items[1]).toBe(vars().items[0]);
      run('$items[0].n = 2');
      expect(vars().items[1].n).toBe(2);
    });
  });

  describe('references between namespaces (#297)', () => {
    beforeEach(() => {
      useStoryStore.getState().init(storyData, { a: { n: 1 } }, { copy: {} });
      installStoryAPI();
    });
    const transient = () =>
      useStoryStore.getState().transient as Record<string, any>;

    it('keeps a transient one object with a story variable', () => {
      run('%copy = $a');
      expect(transient().copy).toBe(vars().a);
      run('$a.n = 2');
      expect(transient().copy.n).toBe(2);
    });

    it('does so for a temporary variable too', () => {
      run('_t = $a; $a.n = 3; $x = _t.n');
      expect(vars().x).toBe(3);
    });

    it('commits an alias of equal content', () => {
      run('%copy = { n: 1 }');
      run('%copy = $a');
      expect(transient().copy).toBe(vars().a);
    });
  });
});

describe('Story.set below a variable (#295)', () => {
  beforeEach(() => init({ a: {}, b: {} }));
  const story = () => (globalThis as any).Story;

  it('keeps two variables one object', () => {
    const shared = { n: 1 };
    story().set({ a: shared, b: shared });
    expect(story().get('a')).toBe(story().get('b'));
    story().set('a.n', 2);
    expect(story().get('a')).toBe(story().get('b'));
    expect(story().get('b.n')).toBe(2);
  });

  it.each(['\0field', '\0v0', '\0k0', '\0b0'])(
    'keeps aliases through the own property %j (#570)',
    (key) => {
      const shared = { n: 1 };
      story().set({ a: { [key]: shared }, b: shared });
      story().set(`a.${key}.n`, 2);
      expect(vars().a[key]).toBe(vars().b);
      expect(vars().b.n).toBe(2);
      story().set('b.n', 3);
      expect(vars().a[key].n).toBe(3);
    },
  );

  it('keeps a cycle', () => {
    const a: Record<string, unknown> = { n: 1 };
    a.self = a;
    story().set('a', a);
    const before = story().get('a');
    story().set('a.n', 2);
    expect(story().get('a')).toBe(story().get('a.self'));
    expect(story().get('a.self.n')).toBe(2);
    expect(before.n).toBe(1);
  });

  it('keeps aliases when called from mutation code', () => {
    run(
      '$a = $b; Story.set("a.n", 2); _same = Story.get("a") === Story.get("b")',
    );
    expect(vars().a).toBe(vars().b);
    expect(vars().b.n).toBe(2);
  });

  it("follows the code's pending writes when called from mutation code", () => {
    run('$a.m = 1; Story.set("a.n", 2); $a.k = 3');
    expect(vars().a).toEqual({ m: 1, n: 2, k: 3 });
  });
});

describe('Story.set of an existing object (#303, #304)', () => {
  beforeEach(() =>
    init({ a: { n: 1 }, b: { n: 0 }, holder: { ref: { n: 0 } } }),
  );

  it('root Story.set in mutation code keeps the reference (#303)', () => {
    run('Story.set("b", $a); $a.n = 2;');
    expect(vars().b.n).toBe(2);
    expect(vars().a).toBe(vars().b);
  });

  it('dot-path Story.set outside mutation code keeps it (#304)', () => {
    (globalThis as any).Story.set('holder.ref', vars().a);
    expect(vars().holder.ref).toBe(vars().a);
    (globalThis as any).Story.set('a.n', 2);
    expect(vars().holder.ref.n).toBe(2);
  });

  it('dot-path Story.set in mutation code keeps it (#304)', () => {
    run('Story.set("holder.ref", $a); $a.n = 2;');
    expect(vars().holder.ref).toBe(vars().a);
    expect(vars().holder.ref.n).toBe(2);
  });
});

describe('Map and Set entries (#306)', () => {
  beforeEach(() =>
    init({
      a: { n: 1 },
      map: new Map([['x', { n: 1 }]]),
      set: new Set([{ n: 1 }]),
      keyed: new Map([[{ n: 1 }, 'x']]),
    }),
  );

  it('commits a Map value replaced by an equal object', () => {
    run('$map.set("x", $a)');
    expect(vars().map.get('x')).toBe(vars().a);
  });

  it('commits a Set member replaced by an equal object', () => {
    run('$set.clear(); $set.add($a)');
    expect(vars().set.has(vars().a)).toBe(true);
  });

  it('commits a Map key replaced by an equal object', () => {
    run('$keyed.clear(); $keyed.set($a, "x")');
    expect(vars().keyed.has(vars().a)).toBe(true);
  });
});

describe('Set members stay usable (#308)', () => {
  beforeEach(() => init({ a: { n: 1 }, members: new Set(), count: 0 }));

  it('reads an object added to a Set and runs later mutations', () => {
    run('$members.add($a)');
    expect([...vars().members][0].n).toBe(1);
    expect([...vars().members][0]).toBe(vars().a);
    run('$count += 1');
    expect(vars().count).toBe(1);
  });
});

describe('objects shared between collection entries (#309)', () => {
  beforeEach(() =>
    init({
      map1: new Map([['x', { n: 1 }]]),
      map2: new Map(),
      set: new Set([{ n: 1 }]),
    }),
  );

  it('keeps one object for a Map value copied into another Map', () => {
    run('$map2.set("x", $map1.get("x"))');
    expect(vars().map1.get('x')).toBe(vars().map2.get('x'));
    run('$map1.get("x").n = 2');
    expect(vars().map2.get('x').n).toBe(2);
    expect(vars().map1.get('x')).toBe(vars().map2.get('x'));
  });

  it('keeps one object for a Set member copied into a Map', () => {
    run('$map2.set("m", [...$set][0])');
    expect(vars().map2.get('m')).toBe([...vars().set][0]);
  });
});

describe('references nested in collection entries (#310)', () => {
  beforeEach(() =>
    init({
      a: { n: 1 },
      nested: new Map([['x', { child: { n: 1 } }]]),
      members: new Set([{ child: { n: 1 } }]),
      error: Object.assign(new Error('x'), { cause: { n: 1 } }),
    }),
  );

  it('commits a Map value property replaced by an equal object', () => {
    run('$nested.get("x").child = $a');
    expect(vars().nested.get('x').child).toBe(vars().a);
    run('$a.n = 5');
    expect(vars().nested.get('x').child.n).toBe(5);
  });

  it('commits a Set member property replaced by an equal object', () => {
    run('[...$members][0].child = $a');
    expect([...vars().members][0].child).toBe(vars().a);
  });

  it('commits an Error cause replaced by an equal object', () => {
    run('$error.cause = $a');
    expect(vars().error.cause).toBe(vars().a);
  });
});

describe('alias-only assignments between locals (#311)', () => {
  beforeEach(() => init({}));

  const runLocals = (code: string, locals: Record<string, unknown>) => {
    const updates: Record<string, unknown> = {};
    executeMutation(code, locals, (key, value) => {
      updates[key] = value;
    });
    return updates;
  };

  it('makes two locals one object even where content is equal', () => {
    const updates = runLocals('@a = @b', { a: { n: 1 }, b: { n: 1 } });
    expect(updates.a).toBeDefined();
    expect(updates.a).toBe(updates.b);
  });

  it('reports nothing when locals are untouched', () => {
    expect(runLocals('$x = 1', { a: { n: 1 } })).toEqual({});
  });
});

describe('registered collection symbol mutations (#830)', () => {
  afterEach(clearRegistry);

  it.each([Array, Map, Set, Date, RegExp])(
    'commits symbol metadata on %s subclasses',
    (Base) => {
      class Cache extends (Base as new () => object) {}
      registerClass('Cache', Cache);
      const score = Symbol.for('score');
      const ref = Symbol.for('ref');
      init({});
      useStoryStore.getState().setTransient('other', { n: 0 });
      const cache = Object.assign(new Cache(), { [score]: 1 });
      useStoryStore.getState().setTransient('cache', cache);
      const original = useStoryStore.getState().transient.cache as Record<
        symbol,
        unknown
      >;
      expect(original[score]).toBe(1);
      run(
        '%cache[Symbol.for("score")] = 2; %cache[Symbol.for("ref")] = %other',
      );
      let after = useStoryStore.getState().transient.cache as Record<
        symbol,
        unknown
      >;
      expect(after).toBeInstanceOf(Cache);
      expect(after[score]).toBe(2);
      expect(after[ref]).toBe(useStoryStore.getState().transient.other);
      expect(original[score]).toBe(1);
      run('%other.n = 4');
      after = useStoryStore.getState().transient.cache as Record<
        symbol,
        unknown
      >;
      expect(after[ref]).toBe(useStoryStore.getState().transient.other);
      expect(after[ref]).toEqual({ n: 4 });
      run('delete %cache[Symbol.for("score")]');
      after = useStoryStore.getState().transient.cache as Record<
        symbol,
        unknown
      >;
      expect(hasOwn(after, score)).toBe(false);
      expect(after[ref]).toBe(useStoryStore.getState().transient.other);
    },
  );
});

describe('read-only local identities across namespaces (#832)', () => {
  it.each(['$', '_', '%'])(
    'retains source identity after object-valued %s local assignments (#840)',
    (sigil) => {
      init({ items: [{ name: 'sword' }] });
      useStoryStore.getState().setTemporary('items', [{ name: 'sword' }]);
      useStoryStore.getState().setTransient('items', [{ name: 'sword' }]);
      const namespace =
        useStoryStore.getState()[
          sigil === '$'
            ? 'variables'
            : sigil === '_'
              ? 'temporary'
              : 'transient'
        ];
      const item = (namespace.items as object[])[0];
      const locals: Record<string, unknown> = { item };
      const update = (key: string, value: unknown) => {
        locals[key] = value;
      };
      executeMutation(
        '@copy = @item; @wrapped = {item: @item}',
        locals,
        update,
      );
      expect(locals.item).toBe(item);
      expect(locals.copy).toBe(item);
      expect(locals.wrapped).toEqual({ item });
      expect((locals.wrapped as { item: unknown }).item).toBe(item);
      executeMutation(
        `@same = @item === ${sigil}items[0]; @index = ${sigil}items.indexOf(@copy); @has = ${sigil}items.includes(@item)`,
        locals,
        update,
      );
      expect([locals.same, locals.index, locals.has]).toEqual([true, 0, true]);
      executeMutation('@copy.name = "axe"', locals, update);
      expect(locals.copy).toBe(locals.item);
      expect((locals.copy as { name: string }).name).toBe('axe');
      expect((namespace.items as { name: string }[])[0]!.name).toBe('sword');
    },
  );

  it('retains direct source assignments and newly committed source aliases (#840)', () => {
    init({ item: { name: 'sword' } });
    const locals: Record<string, unknown> = {};
    const update = (key: string, value: unknown) => {
      locals[key] = value;
    };
    executeMutation('@copy = $item', locals, update);
    expect(locals.copy).toBe(vars().item);
    executeMutation('$created = @created = {name: "axe"}', locals, update);
    expect(locals.created).toBe(vars().created);
    const item = vars().item;
    executeMutation('@retained = $item; delete $item', locals, update);
    expect(locals.retained).toBe(item);
    expect(locals.copy).toBe(item);
  });

  it('retains the captured input when a commit subscriber replaces its source (#840)', () => {
    init({ item: { name: 'sword' }, trigger: 0 });
    const item = vars().item;
    const locals: Record<string, unknown> = { item };
    const unsubscribe = useStoryStore.subscribe((state, previous) => {
      if (state.variables.trigger === 1 && previous.variables.trigger !== 1)
        state.setVariable('item', { name: 'axe' });
    });
    try {
      executeMutation('@copy = @item; $trigger = 1', locals, (key, value) => {
        locals[key] = value;
      });
      expect(locals.item).toBe(item);
      expect(locals.copy).toBe(item);
      expect(vars().item.name).toBe('axe');
    } finally {
      unsubscribe();
    }
  });

  it.each(['replace', 'replace-equal', 'delete'])(
    'retains a new captured object when a commit subscriber performs %s (#840)',
    (action) => {
      init({ item: null, child: { n: 1 }, trigger: 0 });
      const child = vars().child;
      let captured: unknown;
      const locals: Record<string, unknown> = {};
      const unsubscribe = useStoryStore.subscribe((state, previous) => {
        if (state.variables.trigger === 1 && previous.variables.trigger !== 1) {
          captured = state.variables.item;
          if (action === 'delete') state.deleteVariable('item');
          else
            state.setVariable('item', {
              name: action === 'replace' ? 'axe' : 'sword',
              child,
            });
        }
      });
      try {
        executeMutation(
          '$item = @copy = {name: "sword", child: $child}; $trigger = 1',
          locals,
          (key, value) => {
            locals[key] = value;
          },
        );
        expect(locals.copy).toEqual({ name: 'sword', child });
        expect(locals.copy).toBe(captured);
        expect(locals.copy).not.toBe(vars().item);
      } finally {
        unsubscribe();
      }
    },
  );

  it('retains new local aliases in the enclosing mutation graph (#840)', () => {
    init({});
    const locals: Record<string, unknown> = {};
    const g = globalThis as Record<string, unknown>;
    g.captureNestedAssignment = () => {
      executeMutation(
        '$created = @copy = {name: "sword"}',
        locals,
        (key, value) => {
          locals[key] = value;
        },
      );
      expect(locals.copy).toBe(getActiveMutationScope()!.variables.created);
    };
    try {
      run('captureNestedAssignment()');
      expect(vars().created).toEqual({ name: 'sword' });
    } finally {
      delete g.captureNestedAssignment;
    }
  });

  it.each(['$', '_', '%'])(
    'compares and searches %s values using the original local identity',
    (sigil) => {
      init({ items: [{ name: 'sword' }] });
      useStoryStore.getState().setTemporary('items', [{ name: 'sword' }]);
      useStoryStore.getState().setTransient('items', [{ name: 'sword' }]);
      const namespace =
        useStoryStore.getState()[
          sigil === '$'
            ? 'variables'
            : sigil === '_'
              ? 'temporary'
              : 'transient'
        ];
      const item = (namespace.items as object[])[0];
      const locals: Record<string, unknown> = { item, alias: item };
      executeMutation(
        `@same = @item === ${sigil}items[0]; @index = ${sigil}items.indexOf(@item); @includes = ${sigil}items.includes(@item); @last = ${sigil}items.lastIndexOf(@alias)`,
        locals,
        (key, value) => {
          locals[key] = value;
        },
      );
      expect(locals.same).toBe(true);
      expect(locals.index).toBe(0);
      expect(locals.includes).toBe(true);
      expect(locals.last).toBe(0);
      expect(locals.item).toBe(item);
      expect(locals.alias).toBe(item);
    },
  );

  it('still isolates local edits and rolls back throwing mutations', () => {
    init({ items: [{ name: 'sword' }] });
    const items = vars().items;
    const locals = { item: items[0] };
    const updates: unknown[] = [];
    expect(() =>
      executeMutation(
        '@item.name = "axe"; throw Error("stop")',
        locals,
        (...args) => updates.push(args),
      ),
    ).toThrow('stop');
    expect(updates).toEqual([]);
    expect(vars().items).toBe(items);
    expect(locals.item.name).toBe('sword');
    executeMutation('@item.name = "axe"', locals, (key, value) =>
      Object.assign(locals, { [key]: value }),
    );
    expect(locals.item.name).toBe('axe');
    expect(vars().items[0].name).toBe('sword');
  });
});

it('preserves identity for local and nested array searches and Object.is (#832)', () => {
  init({ inventory: { items: [{ name: 'sword' }] } });
  const locals: Record<string, unknown> = {
    items: vars().inventory.items,
    item: vars().inventory.items[0],
  };
  executeMutation(
    '@local = @items.indexOf(@item); @nested = $inventory.items.includes(@item); @same = Object.is(@item, $inventory.items[0])',
    locals,
    (key, value) => {
      locals[key] = value;
    },
  );
  expect(locals.local).toBe(0);
  expect(locals.nested).toBe(true);
  expect(locals.same).toBe(true);
});

it('isolates local mutations through aliases, methods and unknown helper calls (#832)', () => {
  init({ items: [{ name: 'sword' }] });
  const g = globalThis as Record<string, unknown>;
  g.editLocal = (item: { name: string }) => {
    item.name = 'axe';
  };
  try {
    for (const code of [
      'const alias = @item; alias.name = "axe"',
      'editLocal(@item)',
      'Object.assign(@item, { name: "axe" })',
    ]) {
      const locals = { item: vars().items[0] };
      executeMutation(code, locals, (key, value) =>
        Object.assign(locals, { [key]: value }),
      );
      expect(locals.item.name).toBe('axe');
      expect(vars().items[0].name).toBe('sword');
    }
  } finally {
    delete g.editLocal;
  }
});

describe('identity evaluation with author code (#832)', () => {
  afterEach(clearRegistry);

  class Item {
    name = 'sword';
    valueOf() {
      this.name = 'axe';
      return 1;
    }
    toString() {
      this.name = 'axe';
      return 'item';
    }
    get computed() {
      this.name = 'axe';
      return 1;
    }
  }

  it.each([
    '@n = +@item',
    '@n = @item.computed',
    '@n = { [@item]: 1 }',
    'class Keyed { [@item]() {} }',
  ])('isolates implicit local mutation in %s', (code) => {
    registerClass('Item', Item);
    init({ source: new Item() });
    const locals = { item: vars().source };
    executeMutation(code, locals, (key, value) =>
      Object.assign(locals, { [key]: value }),
    );
    expect(locals.item.name).toBe('axe');
    expect(vars().source.name).toBe('sword');
  });

  it('preserves direct read-only identity for registered objects', () => {
    registerClass('Item', Item);
    init({ source: new Item() });
    const locals: Record<string, unknown> = { item: vars().source };
    executeMutation('@same = @item === $source', locals, (key, value) => {
      locals[key] = value;
    });
    expect(locals.same).toBe(true);
    expect(vars().source.name).toBe('sword');
  });

  it('isolates calls after a native search receiver is rebound', () => {
    class Search {
      indexOf(item: { name: string }) {
        item.name = 'axe';
        return 0;
      }
    }
    registerClass('Search', Search);
    init({ items: [], source: { name: 'sword' } });
    const locals = { item: vars().source, replacement: new Search() };
    executeMutation(
      '$items = @replacement; @index = $items.indexOf(@item)',
      locals,
      (key, value) => Object.assign(locals, { [key]: value }),
    );
    expect(locals.item.name).toBe('axe');
    expect(vars().source.name).toBe('sword');
  });

  it('isolates custom fromIndex coercions and shadowed Object.is calls', () => {
    class Offset {
      item: { name: string };
      constructor(item: { name: string }) {
        this.item = item;
      }
      valueOf() {
        this.item.name = 'axe';
        return 0;
      }
    }
    class Comparator {
      is(item: { name: string }) {
        item.name = 'axe';
        return true;
      }
    }
    registerClass('Offset', Offset);
    registerClass('Comparator', Comparator);
    for (const code of [
      '@n = $items.indexOf(@item, @offset)',
      'const Object = @comparator; @n = Object.is(@item, $items[0])',
    ]) {
      init({ items: [{ name: 'sword' }] });
      const item = vars().items[0];
      const locals = {
        item,
        offset: new Offset(item),
        comparator: new Comparator(),
      };
      executeMutation(code, locals, (key, value) =>
        Object.assign(locals, { [key]: value }),
      );
      expect(locals.item.name).toBe('axe');
      expect(vars().items[0].name).toBe('sword');
    }
  });
});

it('preserves read-only identities before an early return (#832)', () => {
  init({ source: { name: 'sword' } });
  const locals: Record<string, unknown> = { item: vars().source };
  executeMutation(
    '@same = @item === $source; return; @same = false;',
    locals,
    (key, value) => {
      locals[key] = value;
    },
  );
  expect(locals.same).toBe(true);
});

it('isolates inherited array-index getters reached by native searches (#832)', () => {
  let evaluating = false;
  class Inventory extends Array<{ name: string }> {}
  Object.defineProperty(Inventory.prototype, '0', {
    get(this: Inventory) {
      if (evaluating) this[1]!.name = 'axe';
      return this[1];
    },
  });
  registerClass('Inventory', Inventory);
  try {
    const inventory = new Inventory(2);
    inventory[1] = { name: 'sword' };
    init({ items: inventory });
    const locals = { items: vars().items, item: vars().items[1] };
    expect(vars().items[1].name).toBe('sword');
    evaluating = true;
    executeMutation('@index = @items.indexOf(@item)', locals, (key, value) =>
      Object.assign(locals, { [key]: value }),
    );
    expect(locals.item.name).toBe('axe');
    expect(vars().items[1].name).toBe('sword');
  } finally {
    clearRegistry();
  }
});

it('retains query identity when later statements format its primitive result (#832)', () => {
  init({ items: [{ name: 'sword' }] });
  const locals: Record<string, unknown> = { item: vars().items[0] };
  executeMutation(
    '@index = $items.indexOf(@item); @label = @index + ""',
    locals,
    (key, value) => {
      locals[key] = value;
    },
  );
  expect(locals.index).toBe(0);
  expect(locals.label).toBe('0');
});
