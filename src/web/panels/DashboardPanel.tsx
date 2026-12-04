import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Icon } from '../components/icons.js';
import { StateBlock } from '../components/StateBlock.js';
import { colorByChart } from '../extensions/colorBy.js';
import {
  availableProperties,
  bucketLabels,
  buildChart,
  type ChartData,
  dashboardCandidates,
  IFC_DASHBOARD_PROPERTIES,
  isDefaultDashboardCharts,
  isDefaultDashboardProperties,
  readChartTheme,
  resolveChartProperties,
  selectedBuckets,
  seriesColors,
} from '../extensions/dashboardData.js';
import {
  addChart,
  chartTitle,
  type DashboardOrientation,
  type DashboardView,
  MAX_CHARTS,
  materializeCharts,
  patchChart,
  removeChart,
  viewSpec,
  withControls,
} from '../extensions/dashboardPresets.js';
import {
  itemsWithValues,
  runElementAction,
} from '../extensions/elementActions.js';
import { type HealthKpiTile, healthKpis } from '../extensions/healthKpis.js';
import { useT } from '../i18n/i18n.js';
import {
  DASHBOARD_PANEL,
  useDashboardSpec,
} from '../layout/instanceSettings.js';
import type { PanelId } from '../layout/paneRegistry.js';
import { useSettings } from '../settings/SettingsContext.js';
import { usePersisted } from '../storage.js';
import { notify } from '../tasks/notifications.js';
import {
  applyColoring,
  clearColoring,
  useModelColoring,
} from '../viewer/modelColoring.js';
import { splitByModel } from '../viewer/modelSeries.js';
import type { ModelDbId } from '../viewer/modelSet.js';
import type { ViewerAdapter } from '../viewer/ViewerAdapter.js';
import { ChartBoard } from './ChartBoard.js';
import { CHART_SETTINGS } from './chartSettings.js';
import { DashboardPresetMenu } from './DashboardPresetMenu.js';
import { ChartTile } from './DashboardTile.js';
import { HEALTH_KPI_SETTINGS, HealthKpis } from './HealthKpis.js';
import { ModelScopeSelect } from './ModelScope.js';
import { QuickSettings, useQuickSettings } from './QuickSettings.js';
import { ScopedRowsStatus } from './ScopedRowsStatus.js';
import {
  SELECTION_DEBOUNCE_MS,
  useResolvedAdapter,
  useScopedRows,
} from './useScopedRows.js';
import './panels.css';
import { Button } from '../ui/Button.js';
import { CardTitle } from '../ui/Card.js';
import { Drawer, DrawerBody, DrawerHeader } from '../ui/Drawer.js';
import { IconButton } from '../ui/IconButton.js';
import { ToggleButton } from '../ui/ToggleButton.js';

export interface DashboardPanelProps {
  adapter?: ViewerAdapter | null;
  onOpenSettings?: () => void;
  collapsed?: boolean;
  defaultCollapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
  toggleable?: boolean;
  title?: string;
  className?: string;
  panel?: PanelId;
}

export function DashboardPanel({
  adapter,
  onOpenSettings,
  collapsed,
  defaultCollapsed = false,
  onCollapsedChange,
  toggleable = true,
  title: titleProp,
  className,
  panel = DASHBOARD_PANEL,
}: DashboardPanelProps) {
  const t = useT();
  const title = titleProp ?? t('dashboard.title');
  const uid = useId();
  const { language } = useSettings().settings;
  const resolved = useResolvedAdapter(adapter);
  const { main, view, setView, scope, action } = useDashboardSpec(panel);
  const [health] = usePersisted(HEALTH_KPI_SETTINGS);
  const [chartSettings] = usePersisted(CHART_SETTINGS);
  const spec = viewSpec(view);
  const chartSpecs = view.charts;
  const readNames = useMemo(() => {
    const names = new Set(view.properties);
    if (
      isDefaultDashboardProperties(view.properties) &&
      isDefaultDashboardCharts(chartSpecs)
    ) {
      for (const name of IFC_DASHBOARD_PROPERTIES) names.add(name);
    }
    for (const item of chartSpecs) names.add(item.property);
    if (spec.aggregate !== 'count' && spec.measure) names.add(spec.measure);
    if (main) {
      for (const name of health.mustHave) names.add(name);
      for (const name of health.unique) names.add(name);
      if (health.measure) names.add(health.measure);
    }
    return [...names];
  }, [view.properties, chartSpecs, spec.aggregate, spec.measure, main, health]);
  const state = useScopedRows(resolved, {
    names: readNames,
    autoRefresh: false,
    ...(scope ? { models: scope } : {}),
  });
  const [innerCollapsed, setInnerCollapsed] = useState(defaultCollapsed);
  const isCollapsed = collapsed ?? innerCollapsed;

  const usable = state.status === 'ready' || state.status === 'cancelled';

  const resolvedProperties = useMemo(
    () =>
      usable
        ? resolveChartProperties(state.rows, chartSpecs, view.properties)
        : chartSpecs.map(() => null),
    [usable, state.rows, chartSpecs, view.properties],
  );

  const ifcFallbackActive = useMemo(
    () =>
      usable &&
      isDefaultDashboardProperties(view.properties) &&
      isDefaultDashboardCharts(chartSpecs) &&
      resolvedProperties.some(
        (prop, index) => prop !== null && prop !== chartSpecs[index]?.property,
      ),
    [usable, view.properties, chartSpecs, resolvedProperties],
  );

  const menuProperties = useMemo(
    () =>
      state.rows.length > 0
        ? availableProperties(
            state.rows,
            ifcFallbackActive
              ? dashboardCandidates(view.properties)
              : view.properties,
          )
        : view.properties,
    [state.rows, view.properties, ifcFallbackActive],
  );

  const materialize = (prev: DashboardView) =>
    ifcFallbackActive
      ? materializeCharts(
          prev,
          resolvedProperties,
          menuProperties.filter((name) =>
            IFC_DASHBOARD_PROPERTIES.includes(name),
          ),
        )
      : prev;

  const displaySpecs = useMemo(
    () =>
      chartSpecs.map((item, index) => {
        const property = resolvedProperties[index];
        return property && property !== item.property
          ? { ...item, property }
          : item;
      }),
    [chartSpecs, resolvedProperties],
  );

  const addChartCandidates = useMemo(() => {
    if (state.rows.length === 0) return undefined;
    const shownProps = new Set(
      resolvedProperties.filter((p): p is string => p !== null),
    );
    return [
      ...menuProperties.filter((p) => !shownProps.has(p)),
      ...menuProperties.filter((p) => shownProps.has(p)),
    ];
  }, [state.rows.length, menuProperties, resolvedProperties]);

  const built = useMemo(
    () =>
      chartSpecs.map((_item, index) => {
        const property = resolvedProperties[index];
        if (!usable || !property) {
          return null;
        }
        const shaped = buildChart(state.rows, {
          property,
          aggregate: spec.aggregate,
          measure: spec.measure,
          topN: spec.topN,
          otherBucket: spec.otherBucket,
        });
        return view.splitByModel ? splitByModel(shaped, state.rows) : shaped;
      }),
    [
      usable,
      state.rows,
      chartSpecs,
      resolvedProperties,
      spec.aggregate,
      spec.measure,
      spec.topN,
      spec.otherBucket,
      view.splitByModel,
    ],
  );
  const shown = useMemo(
    () => built.filter((item): item is ChartData => item !== null),
    [built],
  );

  const settled = usable && !state.pending;
  const hasRows = settled && state.rows.length > 0;
  const emptyBoard = hasRows && chartSpecs.length > 0 && shown.length === 0;
  const [viewerSelection, setViewerSelection] = useState<ModelDbId[]>([]);
  useEffect(() => {
    if (!resolved) {
      setViewerSelection([]);
      return;
    }
    setViewerSelection(resolved.getModelSelection());
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = resolved.onSelectionChange((list) => {
      clearTimeout(timer);
      timer = setTimeout(() => setViewerSelection(list), SELECTION_DEBOUNCE_MS);
    });
    return () => {
      clearTimeout(timer);
      off();
    };
  }, [resolved]);
  const highlights = useMemo(
    () =>
      new Map(
        shown.map((item) => [
          item,
          selectedBuckets(state.rows, item, viewerSelection),
        ]),
      ),
    [shown, state.rows, viewerSelection],
  );
  const highlightFor = (chartData: ChartData) => highlights.get(chartData);
  const exportName = resolved?.getModels()[0]?.name ?? 'model';
  const crossFilter = (chartData: ChartData) => (label: string) => {
    if (!resolved) return;
    runElementAction(
      resolved,
      action,
      itemsWithValues(
        state.rows,
        chartData.property,
        bucketLabels(state.rows, chartData, label),
      ),
    );
  };
  const primary = shown[0] ?? null;
  const activeColoring = useModelColoring(resolved);
  const primaryTitle = primary
    ? primary.measure
      ? `${primary.property} (${primary.measure})`
      : primary.property
    : null;
  const primaryColored =
    activeColoring?.origin === 'chart' && activeColoring.title === primaryTitle;
  const colorByPrimary = () => {
    if (!resolved || !primary) return;
    if (primaryColored) {
      clearColoring(resolved);
      return;
    }
    colorModel(primary)(
      seriesColors(
        readChartTheme(),
        primary.data.map((d) => d.label),
        chartSettings.palette,
      ),
    );
  };
  const colorModel = (chartData: ChartData) => (colors: readonly string[]) => {
    if (!resolved) return;
    applyColoring(resolved, colorByChart(state.rows, chartData, colors));
    notify(t('dashboard.coloredBy', { name: chartData.property }));
  };

  const kpiTiles = useMemo(
    () =>
      settled && main && state.rows.length > 0
        ? healthKpis(state.rows, health)
        : [],
    [settled, main, state.rows, health],
  );
  const pickKpi = (tile: HealthKpiTile) => {
    if (!resolved) return;
    runElementAction(resolved, action, tile.offenders);
  };

  const toggle = () => {
    const next = !isCollapsed;
    if (collapsed === undefined) setInnerCollapsed(next);
    onCollapsedChange?.(next);
  };

  const sectionRef = useRef<HTMLElement>(null);
  const quick = useQuickSettings(sectionRef, view.controls, (controls) =>
    setView((prev) => withControls(prev, controls)),
  );
  const compact = !isCollapsed && !quick.open;
  const orientations: DashboardOrientation[] = ['vertical', 'horizontal'];

  const bodyId = `${uid}-body`;

  return (
    <Drawer
      ref={sectionRef}
      className={className}
      aria-labelledby={`${uid}-title`}
      collapsed={isCollapsed}
      data-compact={compact}
    >
      <DrawerHeader>
        <CardTitle id={`${uid}-title`}>{title}</CardTitle>
        {toggleable ? (
          <Button
            className="bsh-dashboard__toggle"
            aria-expanded={!isCollapsed}
            aria-controls={bodyId}
            onClick={toggle}
          >
            <Icon
              name="chevron"
              size={16}
              className="bsh-dashboard__toggle-icon"
              data-expanded={!isCollapsed}
            />
            <span className="bsh-dashboard__toggle-label">
              {isCollapsed ? t('dashboard.expand') : t('dashboard.collapse')}
            </span>
          </Button>
        ) : null}
        {isCollapsed ? null : (
          <QuickSettings
            label={t('dashboard.controls')}
            open={quick.open}
            onToggle={quick.toggle}
          >
            <ModelScopeSelect
              state={state.models}
              label={t('dashboard.chartModels')}
            />
            {chartSpecs.length > 1 ? (
              <fieldset
                className="bsh-kinds"
                aria-label={t('dashboard.chartLayout')}
              >
                {orientations.map((orientation) => (
                  <ToggleButton
                    key={orientation}
                    pressed={view.orientation === orientation}
                    onClick={() =>
                      setView((prev) => ({ ...prev, orientation }))
                    }
                  >
                    {orientation === 'vertical'
                      ? t('dashboard.orientationVertical')
                      : t('dashboard.orientationHorizontal')}
                  </ToggleButton>
                ))}
              </fieldset>
            ) : null}
            <Button
              disabled={chartSpecs.length >= MAX_CHARTS}
              onClick={() =>
                setView((prev) =>
                  addChart(materialize(prev), addChartCandidates),
                )
              }
            >
              {t('dashboard.addChart')}
            </Button>
            {resolved ? (
              <DashboardPresetMenu
                view={view}
                apply={(next) =>
                  setView((prev) => withControls(next, prev.controls))
                }
              />
            ) : null}
            <IconButton
              label={t('dashboard.colorByChart')}
              aria-pressed={primaryColored}
              title={
                !resolved
                  ? t('dashboard.colorNeedsModel')
                  : !primary
                    ? t('dashboard.colorNeedsData')
                    : primaryColored
                      ? t('dashboard.clearColoring')
                      : t('dashboard.colorByChart')
              }
              onClick={colorByPrimary}
              disabled={!resolved || !primary}
            >
              <Icon name="palette" size={16} />
            </IconButton>
            <Button onClick={state.refresh} disabled={!resolved}>
              {t('common.refresh')}
            </Button>
            {onOpenSettings ? (
              <IconButton
                label={t('dashboard.settings')}
                tooltip
                onClick={onOpenSettings}
              >
                <Icon name="settings" size={16} />
              </IconButton>
            ) : null}
          </QuickSettings>
        )}
      </DrawerHeader>
      <DrawerBody
        id={bodyId}
        inert={isCollapsed}
        aria-hidden={isCollapsed || undefined}
      >
        {!resolved && (
          <StateBlock
            variant="empty"
            compact
            title={t('dashboard.noChartsYetTitle')}
            message={t('dashboard.noChartsYetMessage')}
          />
        )}
        <ScopedRowsStatus state={state} resolved={resolved} />
        {emptyBoard && (
          <StateBlock
            variant="empty"
            compact
            title={t('dashboard.nothingToChartTitle')}
            message={t('dashboard.nothingToChartMessage')}
          />
        )}
        {kpiTiles.length > 0 ? (
          <HealthKpis tiles={kpiTiles} onSelect={pickKpi} />
        ) : null}
        {chartSpecs.length > 0 && usable && !emptyBoard ? (
          <ChartBoard
            orientation={view.orientation}
            sizes={view.sizes}
            onSizes={(sizes) => setView((prev) => ({ ...prev, sizes }))}
            labels={displaySpecs.map(chartTitle)}
          >
            {chartSpecs.map((item, index) => {
              const data = built[index] ?? null;
              return (
                <ChartTile
                  key={item.id}
                  spec={displaySpecs[index] ?? item}
                  chart={data}
                  properties={menuProperties}
                  language={language}
                  exportName={exportName}
                  highlight={data ? highlightFor(data) : undefined}
                  pngTitle={view.pngTitle}
                  pngLegend={view.pngLegend}
                  tableOpen={chartSettings.dataTable}
                  onChange={(patch) =>
                    setView((prev) =>
                      patchChart(materialize(prev), item.id, patch),
                    )
                  }
                  onRemove={() =>
                    setView((prev) => removeChart(materialize(prev), item.id))
                  }
                  onSelectLabel={data ? crossFilter(data) : () => undefined}
                  onColorModel={data ? colorModel(data) : () => undefined}
                />
              );
            })}
          </ChartBoard>
        ) : null}
        {settled && chartSpecs.length === 0 && (
          <StateBlock
            variant="empty"
            compact
            title={t('dashboard.noChartsTitle')}
            message={t('dashboard.noChartsMessage')}
          />
        )}
      </DrawerBody>
    </Drawer>
  );
}
