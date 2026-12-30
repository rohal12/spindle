/** Reset events dispatched by the headless native form adapter. */
export const headlessResetEvents = new WeakSet<Event>();

// Packaged play and headless boot are bundled as separate entry points.
export const resetInputValue = Symbol.for('spindle.resetInputValue');
export type FormResetInput = { [resetInputValue]?: () => void };
