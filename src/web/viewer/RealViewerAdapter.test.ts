import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setActiveLanguage } from '../i18n/activeLanguage.js';
import { buildToolGroup } from '../test/toolGroup.js';
import {
  type AutodeskViewing,
  autodeskWindow,
  type ButtonStates,
  type ComboButton,
  type ControlButton,
  type ControlGroup,
  type GuiViewer3D,
  type InstanceTree,
  type Toolbar,
  type ViewerEvent,
  type ViewerExtension,
  type ViewerExtensionClass,
  type ViewerModel,
} from './autodesk.js';
import {
  RealViewerAdapter,
  SCREEN_MODE_SETTLE_MS,
} from './RealViewerAdapter.js';
import { resetRegion } from './region.js';
import type { ToolGroupSpec } from './ViewerAdapter.js';

const STATE: ButtonStates = { ACTIVE: 0, INACTIVE: 1, DISABLED: 2 };
const SELECTION_EVENT = 'selection-changed';
const SCREEN_MODE_EVENT = 'fullScreenMode';

class FakeButton implements ControlButton {
  state = STATE.INACTIVE;
  tooltip = '';
  iconClass = '';
  visible = true;
  onClick: (ev?: unknown) => void = () => {};

  constructor(readonly id: string) {}

  setToolTip(text: string): void {
    this.tooltip = text;
  }

  setIcon(iconClass: string): void {
    this.iconClass = iconClass;
  }

  setState(state: number): boolean {
    this.state = state;
    return true;
  }

  getState(): number {
    return this.state;
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
  }

  click(): void {
    if (this.state !== STATE.DISABLED) this.onClick();
  }
}

class FakeCombo extends FakeButton implements ComboButton {
  controls: FakeButton[] = [];

  addControl(control: ControlButton): void {
    this.controls.push(control as FakeButton);
  }

  removeControl(control: ControlButton): void {
    this.controls = this.controls.filter((c) => c !== control);
  }
}

class FakeGroup implements ControlGroup {
  controls: (FakeButton | FakeCombo)[] = [];

  constructor(readonly id: string) {}

  addControl(control: ControlButton | ComboButton): void {
    this.controls.push(control as FakeButton);
  }

  removeControl(control: ControlButton | ComboButton | string): void {
    this.controls = this.controls.filter(
      (c) => c !== control && c.id !== control,
    );
  }

  getNumberOfControls(): number {
    return this.controls.length;
  }

  getControl(id: string): ControlButton | undefined {
    return this.controls.find((control) => control.id === id);
  }
}

class FakeToolbar implements Toolbar {
  groups: FakeGroup[] = [];

  addControl(group: ControlGroup): void {
    this.groups.push(group as FakeGroup);
  }

  removeControl(group: ControlGroup | string): void {
    this.groups = this.groups.filter((g) => g !== group && g.id !== group);
  }

  getControl(id: string): ControlGroup | undefined {
    return this.groups.find((g) => g.id === id);
  }
}

class FakeExtension implements ViewerExtension {
  constructor(
    readonly viewer: GuiViewer3D,
    readonly options: unknown,
  ) {}

  load(): boolean {
    return true;
  }

  unload(): boolean {
    return true;
  }
}

const registry = new Map<string, ViewerExtensionClass>();
const registerSpy = vi.fn();
const viewers: FakeViewer[] = [];
const mainLoop: FakeViewer[] = [];
const nativeGroups: FakeGroup[] = [];
const startPlan: { code?: number; error?: Error } = {};

class FakeMeasure {
  list: unknown[] = [];
  activated: string[] = [];

  activate(mode: string): boolean {
    this.activated.push(mode);
    return true;
  }

  getMeasurementList(): unknown[] {
    return this.list;
  }

  deleteMeasurements(): void {
    this.list = [];
  }
}

class FakeViewer implements GuiViewer3D {
  toolbar = new FakeToolbar();
  model: ViewerModel = {
    getBulkProperties: (_ids, _opts, ok) => ok([]),
  };
  measure: FakeMeasure | null = new FakeMeasure();
  selection: number[] = [];
  resizeCalls = 0;
  canvas?: HTMLCanvasElement;
  impl?: { resize?(width: number, height: number): void };
  themed: { id: number; color: unknown }[] = [];
  clearThemingCalls = 0;
  display: { name: string; args: unknown[] }[] = [];
  extensions = new Map<string, ViewerExtension>();
  private readonly listeners = new Map<
    string,
    Set<(ev: ViewerEvent) => void>
  >();

  constructor(public container: HTMLElement) {
    for (const group of nativeGroups) this.toolbar.addControl(group);
    viewers.push(this);
  }

  finishCalls = 0;

  getAllModels?: () => ViewerModel[];

  start(): number | undefined {
    if (startPlan.error) throw startPlan.error;
    if (startPlan.code) return startPlan.code;
    mainLoop.push(this);
    return 0;
  }

  getExtension(id: string): unknown {
    return id === 'Autodesk.Measure' ? (this.measure ?? undefined) : undefined;
  }

  setLightPreset(preset: number): void {
    this.display.push({ name: 'setLightPreset', args: [preset] });
  }

  setGroundShadow(value: boolean): void {
    this.display.push({ name: 'setGroundShadow', args: [value] });
  }

  setDisplayEdges(value: boolean): void {
    this.display.push({ name: 'setDisplayEdges', args: [value] });
  }

  setQualityLevel(ambientOcclusion: boolean, antialiasing: boolean): void {
    this.display.push({
      name: 'setQualityLevel',
      args: [ambientOcclusion, antialiasing],
    });
  }

  setOptimizeNavigation(value: boolean): void {
    this.display.push({ name: 'setOptimizeNavigation', args: [value] });
  }

  setProgressiveRendering(value: boolean): void {
    this.display.push({ name: 'setProgressiveRendering', args: [value] });
  }

  calls(name: string): unknown[][] {
    return this.display
      .filter((call) => call.name === name)
      .map((call) => call.args);
  }

  setTheme(): void {}

  setBackgroundColor(): void {}

  resize(): void {
    this.resizeCalls += 1;
  }

  async loadDocumentNode(): Promise<ViewerModel> {
    return this.model;
  }

  loadGate: Promise<void> | null = null;

  async loadExtension(id: string, options?: unknown): Promise<unknown> {
    await this.loadGate;
    const Extension = registry.get(id);
    if (!Extension) throw new Error(`unknown extension ${id}`);
    const extension = new Extension(this, options);
    await extension.load();
    this.extensions.set(id, extension);
    return extension;
  }

  unloadExtension(id: string): boolean {
    const extension = this.extensions.get(id);
    if (!extension) return false;
    extension.unload();
    this.extensions.delete(id);
    return true;
  }

  getObjectTree(onSuccess: (tree: InstanceTree) => void): void {
    onSuccess({
      getRootId: () => 1,
      getChildCount: () => 0,
      enumNodeChildren: () => {},
    });
  }

  getSelection(): number[] {
    return this.selection;
  }

  clearSelection(): void {
    this.select([]);
  }

  setThemingColor(dbId: number, color: unknown): void {
    this.themed.push({ id: dbId, color });
  }

  clearThemingColors(): void {
    this.clearThemingCalls += 1;
  }

  addEventListener(type: string, cb: (ev: ViewerEvent) => void): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(cb);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, cb: (ev: ViewerEvent) => void): void {
    this.listeners.get(type)?.delete(cb);
  }

  tearDown(): void {
    for (const id of [...this.extensions.keys()]) this.unloadExtension(id);
  }

  finish(): void {
    this.finishCalls += 1;
    mainLoop.splice(mainLoop.indexOf(this), 1);
  }

  select(ids: number[]): void {
    this.selection = ids;
    for (const cb of this.listeners.get(SELECTION_EVENT) ?? []) {
      cb({ dbIdArray: ids });
    }
  }

  emit(type: string): void {
    for (const cb of this.listeners.get(type) ?? []) cb({});
  }
}

function installFakeAutodesk(): void {
  registry.clear();
  registerSpy.mockClear();
  viewers.length = 0;
  mainLoop.length = 0;
  nativeGroups.length = 0;
  delete startPlan.code;
  delete startPlan.error;
  const manager = {
    registerExtension: (id: string, extension: ViewerExtensionClass) => {
      registerSpy(id);
      registry.set(id, extension);
      return true;
    },
  };
  const viewing: AutodeskViewing = {
    Initializer: (_options, cb) => cb(),
    GuiViewer3D: FakeViewer,
    Document: {
      load: (_urn, onSuccess) =>
        onSuccess({ getRoot: () => ({ getDefaultGeometry: () => ({}) }) }),
    },
    Extension: FakeExtension,
    theExtensionManager: manager,
    UI: {
      ControlGroup: FakeGroup,
      Button: Object.assign(FakeButton, { State: STATE }),
      ComboButton: FakeCombo,
    },
    SELECTION_CHANGED_EVENT: SELECTION_EVENT,
    TOOLBAR_CREATED_EVENT: 'toolbar-created',
    FULLSCREEN_MODE_EVENT: SCREEN_MODE_EVENT,
  };
  autodeskWindow().Autodesk = { Viewing: viewing };
  autodeskWindow().THREE = {
    Vector4: class {
      constructor(
        readonly x: number,
        readonly y: number,
        readonly z: number,
        readonly w: number,
      ) {}
    },
  };
}

let container: HTMLElement;
let adapter: RealViewerAdapter;

function sized(el: HTMLElement, width: number, height: number): void {
  Object.defineProperty(el, 'clientWidth', {
    configurable: true,
    value: width,
  });
  Object.defineProperty(el, 'clientHeight', {
    configurable: true,
    value: height,
  });
}

let fullscreenElement: Element | null = null;

function setFullscreenElement(el: Element | null): void {
  fullscreenElement = el;
  Object.defineProperty(document, 'fullscreenElement', {
    configurable: true,
    get: () => fullscreenElement,
  });
}

function makeAdapter(): RealViewerAdapter {
  container = document.createElement('div');
  document.body.appendChild(container);
  adapter = new RealViewerAdapter(container);
  return adapter;
}

function fullSpec() {
  const base = buildToolGroup(adapter);
  const exportTool = base.exports[0];
  if (!base.paint || !exportTool) throw new Error('tool spec incomplete');
  return { ...base, paint: base.paint, exportTool };
}

function specWith(
  overrides: Partial<NonNullable<ToolGroupSpec['paint']>> = {},
) {
  const base = fullSpec();
  return {
    ...base,
    paint: { ...base.paint, ...overrides },
  };
}

function currentGroup(viewer: FakeViewer): FakeGroup {
  const group = viewer.toolbar.groups[0];
  if (!group) throw new Error('tool group missing');
  return group;
}

function parts(viewer: FakeViewer) {
  const group = currentGroup(viewer);
  const combo = group.controls[0] as FakeCombo;
  const exportButton = group.controls[1] as FakeButton;
  const geometryButton = group.controls[2] as FakeButton;
  const ifcButton = group.controls[3] as FakeButton;
  const reset = combo.controls[combo.controls.length - 1] as FakeButton;
  const swatches = combo.controls.slice(0, -1) as FakeButton[];
  return {
    group,
    combo,
    exportButton,
    geometryButton,
    ifcButton,
    reset,
    swatches,
  };
}

beforeEach(() => {
  resetRegion();
  installFakeAutodesk();
});

afterEach(() => {
  setFullscreenElement(null);
  adapter?.destroy();
  container?.remove();
  autodeskWindow().Autodesk = undefined;
  autodeskWindow().THREE = undefined;
});

describe('RealViewerAdapter tool group extension', () => {
  it('registers an Autodesk extension and mounts one control group after the model loads', async () => {
    makeAdapter();
    adapter.registerToolGroup(buildToolGroup(adapter));
    await adapter.load('dXJu');
    const viewer = viewers[0] as FakeViewer;
    expect(registerSpy).toHaveBeenCalledTimes(1);
    expect(registerSpy).toHaveBeenCalledWith('BimShowcaseHub.Tools');
    expect(viewer.extensions.has('BimShowcaseHub.Tools')).toBe(true);
    expect(viewer.toolbar.groups).toHaveLength(1);
    const {
      group,
      combo,
      exportButton,
      geometryButton,
      ifcButton,
      reset,
      swatches,
    } = parts(viewer);
    expect(group.id).toBe('bim-showcase-hub-tools');
    expect(group.controls).toHaveLength(4);
    expect(combo).toBeInstanceOf(FakeCombo);
    expect(combo.tooltip).toBe('Paint selection');
    expect(combo.iconClass).toBe('bsh-ico-paint');
    expect(swatches.map((s) => s.tooltip)).toEqual([
      'Select elements to paint',
      'Select elements to paint',
      'Select elements to paint',
    ]);
    expect(swatches.map((s) => s.iconClass)).toEqual([
      'bsh-ico-paint-swatch',
      'bsh-ico-paint-swatch',
      'bsh-ico-paint-swatch',
    ]);
    expect(reset.iconClass).toBe('bsh-ico-reset');
    expect(exportButton.tooltip).toBe('Export to Excel');
    expect(exportButton.iconClass).toBe('bsh-ico-export');
    expect(geometryButton.tooltip).toBe('Export geometry (GLB)');
    expect(geometryButton.iconClass).toBe('bsh-ico-glb');
    expect(ifcButton.tooltip).toBe('Export IFC');
    expect(ifcButton.iconClass).toBe('bsh-ico-ifc');
  });

  it('mounts immediately when registered after the model is loaded', async () => {
    makeAdapter();
    await adapter.load('dXJu');
    const viewer = viewers[0] as FakeViewer;
    expect(viewer.toolbar.groups).toHaveLength(0);
    adapter.registerToolGroup(buildToolGroup(adapter));
    await vi.waitFor(() => expect(viewer.toolbar.groups).toHaveLength(1));
  });

  it('registers the extension class once across adapters', async () => {
    makeAdapter();
    adapter.registerToolGroup(buildToolGroup(adapter));
    await adapter.load('dXJu');
    const second = new RealViewerAdapter(document.createElement('div'));
    second.registerToolGroup(buildToolGroup(second));
    await second.load('dXJu');
    expect(registerSpy).toHaveBeenCalledTimes(1);
    expect(viewers[1]?.toolbar.groups).toHaveLength(1);
    second.destroy();
  });

  it('keeps swatches disabled until the selection is non-empty and enables reset after painting', async () => {
    makeAdapter();
    const onReset = vi.fn();
    adapter.registerToolGroup(specWith({ onReset }));
    await adapter.load('dXJu');
    const viewer = viewers[0] as FakeViewer;
    const { reset, swatches } = parts(viewer);
    for (const swatch of swatches) expect(swatch.state).toBe(STATE.DISABLED);
    expect(reset.state).toBe(STATE.DISABLED);
    expect(reset.tooltip).toBe('Nothing painted yet');

    swatches[0]?.click();
    expect(viewer.themed).toHaveLength(0);

    viewer.select([11, 12]);
    for (const swatch of swatches) expect(swatch.state).toBe(STATE.INACTIVE);
    expect(swatches[0]?.tooltip).toBe('Paint selected items in red (1)');

    swatches[0]?.click();
    expect(viewer.themed.map((t) => t.id)).toEqual([11, 12]);
    expect(viewer.selection).toEqual([]);
    for (const swatch of swatches) expect(swatch.state).toBe(STATE.DISABLED);
    expect(reset.state).toBe(STATE.INACTIVE);
    expect(reset.tooltip).toBe('Reset appearance');

    reset.click();
    expect(viewer.clearThemingCalls).toBe(0);
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(reset.state).toBe(STATE.DISABLED);
  });

  it('resets through the adapter and invokes export from the toolbar button', async () => {
    makeAdapter();
    const onExport = vi.fn();
    const base = fullSpec();
    adapter.registerToolGroup({
      ...base,
      exports: [{ ...base.exportTool, onExport }],
    });
    await adapter.load('dXJu');
    const viewer = viewers[0] as FakeViewer;
    const { exportButton, reset, swatches } = parts(viewer);
    viewer.select([5]);
    swatches[1]?.click();
    reset.click();
    expect(
      viewer.themed.filter((entry) => entry.color === null).map((t) => t.id),
    ).toEqual([5]);
    exportButton.click();
    expect(onExport).toHaveBeenCalledTimes(1);
  });

  it('unloads cleanly when the registration is disposed', async () => {
    makeAdapter();
    const dispose = adapter.registerToolGroup(buildToolGroup(adapter));
    await adapter.load('dXJu');
    const viewer = viewers[0] as FakeViewer;
    expect(viewer.toolbar.groups).toHaveLength(1);
    dispose();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(viewer.extensions.size).toBe(0);
    expect(viewer.toolbar.groups).toHaveLength(0);
    viewer.select([1]);
  });

  it('unloads a group whose registration was disposed while the extension was loading', async () => {
    makeAdapter();
    await adapter.load('dXJu');
    const viewer = viewers[0] as FakeViewer;
    let release: () => void = () => {};
    viewer.loadGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const dispose = adapter.registerToolGroup(buildToolGroup(adapter));
    dispose();
    viewer.loadGate = null;
    release();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(viewer.toolbar.groups).toHaveLength(0);
    expect(viewer.extensions.size).toBe(0);
    adapter.registerToolGroup(buildToolGroup(adapter));
    await vi.waitFor(() => expect(viewer.toolbar.groups).toHaveLength(1));
    expect(viewer.extensions.size).toBe(1);
  });

  describe('overlapping registrations while the extension loads', () => {
    async function gatedViewer() {
      makeAdapter();
      await adapter.load('dXJu');
      const viewer = viewers[0] as FakeViewer;
      let release: () => void = () => {};
      viewer.loadGate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const open = () => {
        viewer.loadGate = null;
        release();
      };
      return { viewer, open };
    }

    function specExporting(onExport: () => void) {
      const base = fullSpec();
      return { ...base, exports: [{ ...base.exportTool, onExport }] };
    }

    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

    it('ends with one group bound to the newest controller', async () => {
      const { viewer, open } = await gatedViewer();
      const first = vi.fn();
      const second = vi.fn();
      const disposeFirst = adapter.registerToolGroup(specExporting(first));
      disposeFirst();
      adapter.registerToolGroup(specExporting(second));
      open();
      await settle();
      expect(viewer.toolbar.groups).toHaveLength(1);
      expect(viewer.extensions.size).toBe(1);
      parts(viewer).exportButton.click();
      expect(second).toHaveBeenCalledTimes(1);
      expect(first).not.toHaveBeenCalled();
    });

    it('ends with no group when the last registration is disposed while loading', async () => {
      const { viewer, open } = await gatedViewer();
      const dispose = adapter.registerToolGroup(buildToolGroup(adapter));
      dispose();
      open();
      await settle();
      expect(viewer.toolbar.groups).toHaveLength(0);
      expect(viewer.extensions.size).toBe(0);
    });

    it('still mounts a later registration after unloadExtension throws once', async () => {
      makeAdapter();
      await adapter.load('dXJu');
      const viewer = viewers[0] as FakeViewer;
      const unload = viewer.unloadExtension.bind(viewer);
      let thrown = false;
      viewer.unloadExtension = (id: string) => {
        if (!thrown) {
          thrown = true;
          throw new Error('unload failed');
        }
        return unload(id);
      };
      const load = vi.spyOn(viewer, 'loadExtension');
      const dispose = adapter.registerToolGroup(buildToolGroup(adapter));
      await settle();
      dispose();
      await settle();
      expect(thrown).toBe(true);
      adapter.registerToolGroup(buildToolGroup(adapter));
      await settle();
      expect(load).toHaveBeenCalledTimes(2);
    });

    it('ends with none after register, dispose, register, dispose in a row', async () => {
      const { viewer, open } = await gatedViewer();
      adapter.registerToolGroup(buildToolGroup(adapter))();
      adapter.registerToolGroup(buildToolGroup(adapter))();
      open();
      await settle();
      expect(viewer.toolbar.groups).toHaveLength(0);
      expect(viewer.extensions.size).toBe(0);
    });
  });

  it('removes the group when the adapter is destroyed', async () => {
    makeAdapter();
    adapter.registerToolGroup(buildToolGroup(adapter));
    await adapter.load('dXJu');
    const viewer = viewers[0] as FakeViewer;
    adapter.destroy();
    expect(viewer.extensions.size).toBe(0);
    expect(viewer.toolbar.groups).toHaveLength(0);
  });

  it('resizes the viewer only when the container has a size', async () => {
    makeAdapter();
    await adapter.load('dXJu');
    const viewer = viewers[0] as FakeViewer;
    sized(container, 0, 0);
    const before = viewer.resizeCalls;
    adapter.resize();
    expect(viewer.resizeCalls).toBe(before);
    sized(container, 800, 600);
    adapter.resize();
    expect(viewer.resizeCalls).toBe(before + 1);
  });

  it('clears fixed pixel sizes on the viewer element before resizing', async () => {
    makeAdapter();
    await adapter.load('dXJu');
    const viewer = viewers[0] as FakeViewer;
    const inner = document.createElement('div');
    inner.className = 'adsk-viewing-viewer';
    inner.style.width = '663px';
    inner.style.height = '569px';
    container.appendChild(inner);
    sized(container, 900, 569);
    adapter.resize();
    expect(inner.style.width).toBe('');
    expect(inner.style.height).toBe('');
    expect(viewer.resizeCalls).toBeGreaterThan(0);
  });

  it('forces the render canvas to the container size when viewer.resize leaves it stale', async () => {
    makeAdapter();
    await adapter.load('dXJu');
    const viewer = viewers[0] as FakeViewer;
    const canvas = document.createElement('canvas');
    sized(canvas, 663, 569);
    viewer.canvas = canvas;
    viewer.impl = { resize: vi.fn() };
    sized(container, 900, 569);
    adapter.resize();
    expect(viewer.impl.resize).toHaveBeenCalledWith(900, 569);
  });

  it('does not force the canvas when it already matches the container', async () => {
    makeAdapter();
    await adapter.load('dXJu');
    const viewer = viewers[0] as FakeViewer;
    const canvas = document.createElement('canvas');
    sized(canvas, 900, 569);
    viewer.canvas = canvas;
    viewer.impl = { resize: vi.fn() };
    sized(container, 900, 569);
    adapter.resize();
    expect(viewer.impl.resize).not.toHaveBeenCalled();
  });

  it('rejects a snapshot when the viewer never calls back', async () => {
    vi.useFakeTimers();
    try {
      makeAdapter();
      await adapter.load('dXJu');
      const viewer = viewers[0] as FakeViewer & { getScreenShot?: () => void };
      viewer.getScreenShot = () => {};
      const result = adapter.getScreenshot?.();
      const assertion = expect(result).rejects.toThrow('timed out');
      await vi.advanceTimersByTimeAsync(10_000);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it('revokes the screenshot URL after reading it', async () => {
    makeAdapter();
    await adapter.load('dXJu');
    const viewer = viewers[0] as FakeViewer & {
      getScreenShot?: (w: number, h: number, cb: (url: string) => void) => void;
    };
    viewer.getScreenShot = (_w, _h, cb) => cb('blob:shot');
    const revoke = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => {});
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ blob: async () => new Blob(['x']) })),
    );
    try {
      await adapter.getScreenshot?.();
      expect(revoke).toHaveBeenCalledWith('blob:shot');
    } finally {
      vi.unstubAllGlobals();
      revoke.mockRestore();
    }
  });

  it('revokes a screenshot that arrives after the timeout and reads nothing', async () => {
    vi.useFakeTimers();
    const revoke = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => {});
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    try {
      makeAdapter();
      await adapter.load('dXJu');
      const viewer = viewers[0] as FakeViewer & {
        getScreenShot?: (
          w: number,
          h: number,
          cb: (url: string) => void,
        ) => void;
      };
      let late: (url: string) => void = () => {};
      viewer.getScreenShot = (_w, _h, cb) => {
        late = cb;
      };
      const result = adapter.getScreenshot?.();
      const assertion = expect(result).rejects.toThrow('timed out');
      await vi.advanceTimersByTimeAsync(10_000);
      await assertion;
      late('blob:late');
      expect(revoke).toHaveBeenCalledWith('blob:late');
      expect(fetcher).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      revoke.mockRestore();
      vi.useRealTimers();
    }
  });

  it('passes the requested size to the viewer screenshot', async () => {
    makeAdapter();
    await adapter.load('dXJu');
    const viewer = viewers[0] as FakeViewer & {
      getScreenShot?: (w: number, h: number, cb: (url: string) => void) => void;
    };
    const shot = vi.fn();
    viewer.getScreenShot = shot;
    adapter.getScreenshot?.(1600, 900).catch(() => undefined);
    expect(shot).toHaveBeenCalledWith(1600, 900, expect.any(Function));
  });

  it('ignores resize before a viewer exists', () => {
    makeAdapter();
    expect(() => adapter.resize()).not.toThrow();
  });

  it('disables the swatches again after the model is replaced', async () => {
    makeAdapter();
    adapter.registerToolGroup(buildToolGroup(adapter));
    await adapter.load('dXJu');
    const first = viewers[0] as FakeViewer;
    first.select([11]);
    for (const swatch of parts(first).swatches) {
      expect(swatch.state).toBe(STATE.INACTIVE);
    }
    await adapter.load('dXJu');
    const second = viewers[1] as FakeViewer;
    for (const swatch of parts(second).swatches) {
      expect(swatch.state).toBe(STATE.DISABLED);
    }
  });
});

describe('RealViewerAdapter fullscreen', () => {
  async function loadWithFrame() {
    makeAdapter();
    await adapter.load('dXJu');
    const viewer = viewers[0] as FakeViewer;
    const frame = document.createElement('div');
    frame.className = 'adsk-viewing-viewer';
    container.appendChild(frame);
    viewer.container = frame;
    const canvas = document.createElement('canvas');
    viewer.canvas = canvas;
    const implResize = vi.fn();
    viewer.impl = { resize: implResize };
    sized(container, 800, 600);
    sized(frame, 800, 600);
    return { viewer, frame, canvas, implResize };
  }

  it('keeps the canvas at the fullscreen size instead of forcing it back to the host size', async () => {
    const { frame, canvas, implResize } = await loadWithFrame();
    setFullscreenElement(frame);
    sized(frame, 1440, 900);
    sized(canvas, 1440, 900);
    adapter.resize();
    expect(implResize).not.toHaveBeenCalled();
  });

  it('forces a stale canvas to the fullscreen element size', async () => {
    const { frame, canvas, implResize } = await loadWithFrame();
    setFullscreenElement(frame);
    sized(frame, 1440, 900);
    sized(canvas, 800, 600);
    adapter.resize();
    expect(implResize).toHaveBeenCalledWith(1440, 900);
  });

  it('measures the host again once fullscreen ends', async () => {
    const { frame, canvas, implResize } = await loadWithFrame();
    setFullscreenElement(null);
    sized(frame, 1440, 900);
    sized(canvas, 1440, 900);
    adapter.resize();
    expect(implResize).toHaveBeenCalledWith(800, 600);
  });

  it('ignores a fullscreen element outside the viewer host', async () => {
    const { canvas, implResize } = await loadWithFrame();
    const other = document.createElement('div');
    document.body.appendChild(other);
    sized(other, 1440, 900);
    setFullscreenElement(other);
    sized(canvas, 800, 600);
    adapter.resize();
    expect(implResize).not.toHaveBeenCalled();
    other.remove();
  });

  it.each(['fullscreenchange', 'webkitfullscreenchange'])(
    'resizes on %s when entering and leaving fullscreen',
    async (type) => {
      const { viewer, frame, canvas, implResize } = await loadWithFrame();
      setFullscreenElement(frame);
      sized(frame, 1440, 900);
      sized(canvas, 800, 600);
      const before = viewer.resizeCalls;
      document.dispatchEvent(new Event(type));
      expect(viewer.resizeCalls).toBe(before + 1);
      expect(implResize).toHaveBeenLastCalledWith(1440, 900);
      setFullscreenElement(null);
      sized(canvas, 1440, 900);
      document.dispatchEvent(new Event(type));
      expect(viewer.resizeCalls).toBe(before + 2);
      expect(implResize).toHaveBeenLastCalledWith(800, 600);
    },
  );

  it('resizes again after the screen mode change has settled', async () => {
    const { viewer } = await loadWithFrame();
    vi.useFakeTimers();
    try {
      viewer.emit(SCREEN_MODE_EVENT);
      const before = viewer.resizeCalls;
      vi.advanceTimersByTime(SCREEN_MODE_SETTLE_MS);
      expect(viewer.resizeCalls).toBeGreaterThan(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it('coalesces layout and screen mode resizes into one scheduler', async () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      frames.push(cb);
      return frames.length;
    });
    vi.stubGlobal('cancelAnimationFrame', () => {});
    const { viewer } = await loadWithFrame();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      for (const pending of frames.splice(0)) pending(0);
      vi.runOnlyPendingTimers();
      const before = viewer.resizeCalls;
      adapter.scheduleResize(250);
      viewer.emit(SCREEN_MODE_EVENT);
      adapter.scheduleResize(250);
      expect(frames).toHaveLength(1);
      frames[0]?.(0);
      expect(viewer.resizeCalls).toBe(before + 1);
      vi.advanceTimersByTime(SCREEN_MODE_SETTLE_MS);
      expect(viewer.resizeCalls).toBe(before + 2);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('drops the fill-browser class and resizes when the fullscreen request fails', async () => {
    const { viewer, frame } = await loadWithFrame();
    frame.classList.add('viewer-fill-browser');
    const before = viewer.resizeCalls;
    document.dispatchEvent(new Event('fullscreenerror'));
    expect(frame.classList.contains('viewer-fill-browser')).toBe(false);
    expect(viewer.resizeCalls).toBe(before + 1);
  });

  it('stops listening for fullscreen changes after unload', async () => {
    const { viewer } = await loadWithFrame();
    adapter.unload();
    const before = viewer.resizeCalls;
    document.dispatchEvent(new Event('fullscreenchange'));
    expect(viewer.resizeCalls).toBe(before);
  });
});

describe('RealViewerAdapter initialization', () => {
  const EU_URN = btoa('urn:adsk.wipemea:fs.file:vf.x').replace(/=+$/, '');

  function spyOnInitializer() {
    const viewing = autodeskWindow().Autodesk?.Viewing;
    if (!viewing) throw new Error('fake viewing missing');
    const initializer = vi.fn((_options: unknown, cb: () => void) => {
      setTimeout(cb, 0);
    });
    viewing.Initializer = initializer;
    return initializer;
  }

  it('runs the initializer once for concurrent loads', async () => {
    const initializer = spyOnInitializer();
    const other = new RealViewerAdapter(document.createElement('div'));
    makeAdapter();
    await Promise.all([adapter.load('dXJu'), other.load('dXJu')]);
    expect(initializer).toHaveBeenCalledTimes(1);
    other.destroy();
  });

  it('refuses a model from another region instead of re-initializing', async () => {
    const initializer = spyOnInitializer();
    makeAdapter();
    await adapter.load('dXJu');
    await expect(adapter.load(EU_URN)).rejects.toThrow(
      'This model is in the EU region',
    );
    expect(initializer).toHaveBeenCalledTimes(1);
  });

  it('passes the active app language to the initializer', async () => {
    setActiveLanguage('de');
    try {
      const initializer = spyOnInitializer();
      makeAdapter();
      await adapter.load('dXJu');
      expect(initializer).toHaveBeenCalledWith(
        expect.objectContaining({ language: 'de' }),
        expect.any(Function),
      );
    } finally {
      setActiveLanguage('en');
    }
  });
});

describe('RealViewerAdapter with several viewers', () => {
  function second(): RealViewerAdapter {
    const host = document.createElement('div');
    document.body.appendChild(host);
    return new RealViewerAdapter(host);
  }

  it('never unregisters another viewer when start fails', async () => {
    const healthy = second();
    await healthy.load('urn-b');
    const failing = makeAdapter();
    startPlan.code = 5;
    await expect(failing.load('urn-a')).rejects.toThrow('failed to start');
    failing.destroy();
    failing.destroy();
    expect(mainLoop).toEqual([viewers[0]]);
    expect(viewers[1]?.finishCalls).toBe(0);
    healthy.destroy();
    expect(mainLoop).toEqual([]);
  });

  it('never unregisters another viewer when start throws', async () => {
    const healthy = second();
    await healthy.load('urn-b');
    const failing = makeAdapter();
    startPlan.error = new Error('no webgl');
    await expect(failing.load('urn-a')).rejects.toThrow('no webgl');
    failing.destroy();
    expect(mainLoop).toEqual([viewers[0]]);
  });

  it('finishes a started viewer exactly once', async () => {
    const one = makeAdapter();
    await one.load('urn-a');
    const viewer = viewers[0];
    one.unload();
    one.unload();
    one.destroy();
    expect(viewer?.finishCalls).toBe(1);
  });

  it('keeps the other viewer when one model fails to load', async () => {
    const healthy = second();
    await healthy.load('urn-b');
    const viewing = autodeskWindow().Autodesk?.Viewing;
    if (!viewing) throw new Error('viewing missing');
    viewing.Document.load = (_urn, _ok, onError) => onError?.(4, 'missing');
    const failing = makeAdapter();
    await expect(failing.load('urn-a')).rejects.toThrow('Document load failed');
    failing.destroy();
    expect(mainLoop).toEqual([viewers[0]]);
    expect(viewers[0]?.finishCalls).toBe(0);
  });

  it('keeps an exception in a selection listener out of the viewer', async () => {
    const one = makeAdapter();
    await one.load('urn-a');
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const later = vi.fn();
    one.onSelectionChange(() => {
      throw new Error('listener broke');
    });
    one.onSelectionChange(later);
    expect(() => viewers[0]?.select([7])).not.toThrow();
    expect(later).toHaveBeenCalledWith([{ modelId: 'urn-a', dbId: 7 }]);
    expect(error).toHaveBeenCalled();
  });
});

describe('RealViewerAdapter geometry export', () => {
  it('reads fragments with the world matrix and unit scale', async () => {
    const one = makeAdapter();
    await one.load('urn-a');
    const model = (viewers[0] as FakeViewer).model;
    model.getUnitScale = () => 0.5;
    model.getFragmentList = () => ({
      getCount: () => 2,
      getDbIds: (fragId) => fragId + 1,
      getVizmesh: () => ({
        geometry: {
          vb: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
          vbstride: 3,
          ib: new Uint16Array([0, 1, 2]),
          attributes: { position: { offset: 0 } },
        },
        matrixWorld: {
          elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 0, 0, 1],
        },
        material: { color: { r: 1, g: 0, b: 0 } },
      }),
      isLine: () => false,
      isPoint: () => false,
      isNotLoaded: () => false,
    });
    const { parts } = await one.getGeometryParts();
    expect(parts).toHaveLength(2);
    expect(parts[0]?.dbId).toBe(1);
    expect([...(parts[0]?.positions ?? [])]).toEqual([
      5, 0, 0, 5.5, 0, 0, 5, 0.5, 0,
    ]);
    expect(parts[0]?.color).toEqual([1, 0, 0, 1]);
  });

  function fakeSourceModel(name: string): ViewerModel {
    const model: Partial<ViewerModel> = {
      getUnitScale: () => 1,
      getFragmentList: () => ({
        getCount: () => 1,
        getDbIds: () => 1,
        getVizmesh: () => ({
          geometry: {
            vb: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
            vbstride: 3,
            ib: new Uint16Array([0, 1, 2]),
            attributes: { position: { offset: 0 } },
          },
          matrixWorld: {
            elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
          },
          material: { color: { r: 1, g: 0, b: 0 } },
        }),
        isLine: () => false,
        isPoint: () => false,
        isNotLoaded: () => false,
      }),
      getExternalIdMapping: (ok) => ok({ [`guid-${name}`]: 1 }),
      getBulkProperties: (ids, _opts, ok) =>
        ok(
          ids.map((dbId) => ({
            dbId,
            name: `Element ${name}`,
            properties: [
              {
                displayName: 'Category',
                displayValue: 'Revit Walls',
                displayCategory: 'Identity',
              },
            ],
          })),
        ),
    };
    return model as ViewerModel;
  }

  it('reads the external id map for saved selections', async () => {
    const one = makeAdapter();
    await one.load('urn-a', 'Tower.rvt');
    Object.assign((viewers[0] as FakeViewer).model, fakeSourceModel('a'));
    const info = one.getModels()[0];
    expect(await one.getExternalIdMap(info?.id ?? '')).toEqual({
      'guid-a': 1,
    });
    expect(await one.getExternalIdMap('missing')).toEqual({});
  });

  it('reads properties and external ids as an IFC source', async () => {
    const one = makeAdapter();
    await one.load('urn-a', 'Tower.rvt');
    Object.assign((viewers[0] as FakeViewer).model, fakeSourceModel('a'));
    const info = one.getModels()[0];
    const result = await one.getIfcSource();
    expect(result.models).toHaveLength(1);
    expect(result.models[0]?.id).toBe(info?.id);
    expect(result.models[0]?.name).toBe(info?.name);
    expect(result.models[0]?.elements).toHaveLength(1);
    const element = result.models[0]?.elements[0];
    expect(element?.dbId).toBe(1);
    expect(element?.externalId).toBe('guid-a');
    expect(element?.name).toBe('Element a');
    expect(element?.properties).toEqual({
      Identity: { Category: 'Revit Walls' },
    });
  });

  async function makeLoaded() {
    const one = makeAdapter();
    await one.load('urn-a', 'Tower.rvt');
    return one;
  }

  it('reads every property of one element with its category', async () => {
    const one = await makeLoaded();
    const model = (viewers[0] as FakeViewer).model;
    const asked: unknown[] = [];
    model.getBulkProperties = (ids, opts, ok) => {
      asked.push([ids, opts]);
      ok([
        {
          dbId: 7,
          name: 'Basic Wall',
          properties: [
            { displayName: 'Level', displayValue: 'L1', displayCategory: ' ' },
            { displayName: 'Area', displayValue: 12.5, displayCategory: 'Dim' },
            {
              displayName: 'Ref',
              displayValue: { id: 3 },
              displayCategory: 'X',
            },
          ],
        },
      ]);
    };
    const { id } = one.getModels()[0] as { id: string };
    const [result] = await one.getElementsProperties([
      { modelId: id, dbId: 7 },
    ]);
    expect(asked).toEqual([[[7], {}]]);
    expect(result).toEqual({
      dbId: 7,
      name: 'Basic Wall',
      properties: [
        { category: 'Other', name: 'Level', value: 'L1' },
        { category: 'Dim', name: 'Area', value: 12.5 },
        { category: 'X', name: 'Ref', value: '[object Object]' },
      ],
    });
    expect(
      await one.getElementsProperties([{ modelId: 'nope', dbId: 7 }]),
    ).toEqual([null]);
    model.getBulkProperties = (_ids, _opts, ok) => ok([]);
    expect(await one.getElementsProperties([{ modelId: id, dbId: 8 }])).toEqual(
      [null],
    );
  });

  it('reads many elements with one bulk call per model', async () => {
    const one = await makeLoaded();
    const model = (viewers[0] as FakeViewer).model;
    const asked: number[][] = [];
    model.getBulkProperties = (ids, _opts, ok) => {
      asked.push([...ids]);
      ok(
        ids
          .filter((id) => id !== 9)
          .map((dbId) => ({ dbId, name: `E${dbId}`, properties: [] })),
      );
    };
    const { id } = one.getModels()[0] as { id: string };
    const result = await one.getElementsProperties([
      { modelId: id, dbId: 3 },
      { modelId: id, dbId: 9 },
      { modelId: 'gone', dbId: 1 },
      { modelId: id, dbId: 1 },
    ]);
    expect(asked).toEqual([[3, 9, 1]]);
    expect(result.map((entry) => entry?.name ?? null)).toEqual([
      'E3',
      null,
      null,
      'E1',
    ]);
  });

  it('rejects when the viewer fails to read the properties', async () => {
    const one = await makeLoaded();
    (viewers[0] as FakeViewer).model.getBulkProperties = (
      _ids,
      _opts,
      _ok,
      fail,
    ) => fail?.(new Error('boom'));
    const { id } = one.getModels()[0] as { id: string };
    await expect(
      one.getElementsProperties([{ modelId: id, dbId: 1 }]),
    ).rejects.toThrow('boom');
  });

  it('leaves hidden models out of the IFC source', async () => {
    const one = makeAdapter();
    const viewer = () => viewers[0] as FakeViewer;
    await one.load('urn-a', 'A.rvt');
    const a = viewer().model;
    Object.assign(a, fakeSourceModel('a'));
    const b = fakeSourceModel('b');
    viewer().loadDocumentNode = async () => b;
    viewer().getAllModels = () => [a, b];
    await one.addModel({ urn: 'urn-b', name: 'B.rvt' });
    const [infoA, infoB] = one.getModels();
    one.setModelVisible(infoB?.id as string, false);
    const result = await one.getIfcSource();
    expect(result.models.map((m) => m.id)).toEqual([infoA?.id]);
  });

  describe('getVisible', () => {
    const children = new Map<number, number[]>([
      [1, [2, 5]],
      [2, [3, 4]],
    ]);
    const tree = {
      getRootId: () => 1,
      getChildCount: (id: number) => children.get(id)?.length ?? 0,
      enumNodeChildren: (
        id: number,
        cb: (child: number) => void,
        recursive?: boolean,
      ) => {
        for (const child of children.get(id) ?? []) {
          cb(child);
          if (recursive) tree.enumNodeChildren(child, cb, true);
        }
      },
    };

    interface Plan {
      hidden?: number[][];
      isolated?: number[][];
    }

    async function scene(modelCount: number, plan: Plan) {
      const one = makeAdapter();
      const viewer = () => viewers[0] as FakeViewer;
      await one.load('urn-a', 'A.rvt');
      const a = viewer().model;
      a.getObjectTree = (ok) => ok(tree);
      const models = [a];
      if (modelCount > 1) {
        const b = fakeSourceModel('b');
        b.getObjectTree = (ok) => ok(tree);
        viewer().loadDocumentNode = async () => b;
        models.push(b);
        viewer().getAllModels = () => models;
        await one.addModel({ urn: 'urn-b', name: 'B.rvt' });
      }
      const pick = (lists: number[][] | undefined, model: ViewerModel) =>
        lists?.[models.indexOf(model)] ?? [];
      Object.assign(viewer(), {
        getHiddenNodes: (model: ViewerModel) => pick(plan.hidden, model),
        getIsolatedNodes: (model: ViewerModel) => pick(plan.isolated, model),
      });
      return one;
    }

    const dbIds = (items: { dbId: number }[]) =>
      items.map((item) => item.dbId).sort();

    it.each<[string, Plan, number[]]>([
      ['nothing is hidden or isolated', {}, [3, 4, 5]],
      ['a hidden parent drops its descendants', { hidden: [[2]] }, [5]],
      ['only the isolated leaves stay', { isolated: [[3]] }, [3]],
      [
        'hidden nodes inside an isolated parent are honoured',
        { hidden: [[4]], isolated: [[2]] },
        [3],
      ],
      [
        'a hidden parent wins over isolated descendants',
        { hidden: [[2]], isolated: [[3, 4]] },
        [],
      ],
      [
        'an isolated sibling stays when another branch is hidden',
        { hidden: [[2]], isolated: [[2, 5]] },
        [5],
      ],
    ])('one model: %s', async (_name, plan, expected) => {
      const one = await scene(1, plan);
      expect(dbIds(await one.getVisible())).toEqual(expected);
    });

    it.each<[string, Plan, number[], number[]]>([
      [
        'isolate in one model combines with hide in the other',
        { isolated: [[3], []], hidden: [[], [2]] },
        [3],
        [5],
      ],
      [
        'hidden nodes apply to their own model only',
        { hidden: [[], [5]] },
        [3, 4, 5],
        [3, 4],
      ],
    ])('two models: %s', async (_name, plan, expectedA, expectedB) => {
      const one = await scene(2, plan);
      const [infoA, infoB] = one.getModels();
      const visible = await one.getVisible();
      const of = (info?: { id: string }) =>
        dbIds(visible.filter((item) => item.modelId === info?.id));
      expect(of(infoA)).toEqual(expectedA);
      expect(of(infoB)).toEqual(expectedB);
    });
  });
});

describe('RealViewerAdapter measurements', () => {
  it('reads measurements from the Measure extension and reports a missing one', async () => {
    makeAdapter();
    await adapter.load('dXJu');
    const viewer = viewers[0] as FakeViewer;
    const measure = viewer.measure;
    if (!measure) throw new Error('measure extension missing');
    measure.list = [{ type: 'distance', distance: '2 m' }];
    expect(adapter.listMeasurements()).toEqual([
      { id: 'm0', type: 'distance', value: '2 m' },
    ]);
    const seen = vi.fn();
    const off = adapter.onMeasurementsChange(seen);
    expect(await adapter.startMeasure('distance')).toBe(true);
    expect(measure.activated).toEqual(['distance']);
    expect(seen).not.toHaveBeenCalled();
    adapter.clearMeasurements();
    expect(measure.list).toEqual([]);
    expect(seen).toHaveBeenCalledTimes(1);
    off();
    viewer.measure = null;
    expect(adapter.listMeasurements()).toEqual([]);
    expect(await adapter.startMeasure('area')).toBe(false);
    adapter.clearMeasurements();
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it('refuses to measure without a viewer', async () => {
    makeAdapter();
    expect(await adapter.startMeasure('distance')).toBe(false);
    expect(adapter.listMeasurements()).toEqual([]);
  });

  it('notifies when the Measure extension reports an event', async () => {
    const viewing = autodeskWindow().Autodesk?.Viewing;
    if (!viewing) throw new Error('no viewing');
    viewing.MeasureCommon = {
      Events: {
        MEASUREMENT_COMPLETED_EVENT: 'measurement-completed',
        DELETE_MEASUREMENT_EVENT: 'measurement-deleted',
      },
    };
    makeAdapter();
    await adapter.load('dXJu');
    const seen = vi.fn();
    adapter.onMeasurementsChange(seen);
    const viewer = viewers[0] as FakeViewer;
    viewer.emit('measurement-completed');
    viewer.emit('measurement-deleted');
    delete viewing.MeasureCommon;
    expect(seen).toHaveBeenCalledTimes(2);
  });
});

describe('RealViewerAdapter hidden controls', () => {
  it('hides known controls after the load and reports unknown ids', async () => {
    const nav = new FakeGroup('navTools');
    const section = new FakeButton('toolbar-sectionTool');
    const orbit = new FakeButton('toolbar-orbitTools');
    nav.addControl(section);
    nav.addControl(orbit);
    nativeGroups.push(nav);
    makeAdapter();
    expect(adapter.setHiddenControls(['toolbar-sectionTool'])).toEqual([]);
    await adapter.load('dXJu');
    expect(section.visible).toBe(false);
    expect(orbit.visible).toBe(true);
    expect(
      adapter.setHiddenControls(['toolbar-sectionTool', 'toolbar-nope']),
    ).toEqual(['toolbar-nope']);
    expect(section.visible).toBe(false);
    adapter.setHiddenControls([]);
    expect(section.visible).toBe(true);
  });

  it('reapplies the hidden controls after a later model load', async () => {
    makeAdapter();
    await adapter.load('dXJu');
    const viewer = viewers[0] as FakeViewer;
    const nav = new FakeGroup('navTools');
    const section = new FakeButton('toolbar-sectionTool');
    nav.addControl(section);
    viewer.toolbar.addControl(nav);
    expect(adapter.setHiddenControls(['toolbar-sectionTool'])).toEqual([]);
    expect(section.visible).toBe(false);
    section.visible = true;
    await adapter.addModel({ urn: 'dXJuLXR3bw' });
    expect(section.visible).toBe(false);
  });

  it('hides controls that only appear when the toolbar is created', async () => {
    makeAdapter();
    await adapter.load('dXJu');
    const viewer = viewers[0] as FakeViewer;
    const settings = new FakeGroup('settingsTools');
    const fullscreen = new FakeButton('toolbar-fullscreenTool');
    settings.addControl(fullscreen);
    expect(adapter.setHiddenControls(['toolbar-fullscreenTool'])).toEqual([
      'toolbar-fullscreenTool',
    ]);
    viewer.toolbar.addControl(settings);
    expect(fullscreen.visible).toBe(true);
    viewer.emit('toolbar-created');
    expect(fullscreen.visible).toBe(false);
  });

  it('ignores the hidden list before a viewer exists', () => {
    makeAdapter();
    expect(adapter.setHiddenControls(['toolbar-panTool'])).toEqual([]);
  });
});

describe('RealViewerAdapter display settings', () => {
  it('applies every supported option and reports the unsupported ones', async () => {
    makeAdapter();
    await adapter.load('dXJu');
    const viewer = viewers[0] as FakeViewer;
    expect(
      adapter.applyDisplaySettings({
        lightPreset: 2,
        groundShadow: false,
        groundReflection: true,
        edges: true,
        ambientOcclusion: false,
        antialiasing: true,
        performance: true,
      }),
    ).toEqual(['groundReflection']);
    expect(viewer.calls('setLightPreset')).toEqual([[2]]);
    expect(viewer.calls('setGroundShadow')).toEqual([[false]]);
    expect(viewer.calls('setDisplayEdges')).toEqual([[true]]);
    expect(viewer.calls('setQualityLevel')).toEqual([[false, true]]);
    expect(viewer.calls('setOptimizeNavigation')).toEqual([[true]]);
    expect(viewer.calls('setProgressiveRendering')).toEqual([[false]]);
  });

  it('reapplies the last display settings after each model load', async () => {
    makeAdapter();
    await adapter.load('dXJu');
    const viewer = viewers[0] as FakeViewer;
    adapter.applyDisplaySettings({
      lightPreset: null,
      groundShadow: true,
      groundReflection: true,
      edges: false,
      ambientOcclusion: true,
      antialiasing: true,
      performance: false,
    });
    expect(viewer.calls('setDisplayEdges')).toEqual([[false]]);
    await adapter.addModel({ urn: 'dXJuLXR3bw' });
    expect(viewer.calls('setDisplayEdges')).toEqual([[false], [false]]);
    expect(viewer.calls('setLightPreset')).toEqual([]);
  });

  it('applies nothing before the viewer starts', () => {
    makeAdapter();
    expect(
      adapter.applyDisplaySettings({
        lightPreset: 1,
        groundShadow: true,
        groundReflection: false,
        edges: true,
        ambientOcclusion: true,
        antialiasing: true,
        performance: false,
      }),
    ).toEqual([]);
  });
});
