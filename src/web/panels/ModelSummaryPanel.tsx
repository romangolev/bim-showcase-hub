import { useId, useMemo, useRef, useState } from 'react';
import { Icon } from '../components/icons.js';
import { PaneActionsMenu } from '../components/PaneActionsMenu.js';
import { StateBlock } from '../components/StateBlock.js';
import { writeClipboard } from '../extensions/clipboard.js';
import { saveBlob } from '../extensions/download.js';
import {
  itemsWithValues,
  runElementAction,
  showAllElements,
} from '../extensions/elementActions.js';
import { applyNamePattern, toDelimited } from '../extensions/exportFormats.js';
import {
  emptyShares,
  entryKey,
  formatPercent,
  MAX_SUMMARY_COLUMNS,
  MAX_SUMMARY_ROWS,
  resolveSummaryProperties,
  type SummaryAggregate,
  type SummaryEntry,
  type SummaryView,
  summarize,
  summaryReadProperties,
  summaryTable,
  viewEntries,
} from '../extensions/modelSummary.js';
import { formatCount } from '../i18n/format.js';
import { useT } from '../i18n/i18n.js';
import { SUMMARY_PANEL, useSummarySpec } from '../layout/instanceSettings.js';
import type { PanelId } from '../layout/paneRegistry.js';
import { useSettings } from '../settings/SettingsContext.js';
import type { ViewerAdapter } from '../viewer/ViewerAdapter.js';
import { ModelScopeSelect } from './ModelScope.js';
import { QuickSettings, useQuickSettings } from './QuickSettings.js';
import { ScopedRowsStatus } from './ScopedRowsStatus.js';
import { openSummaryProperty } from './SummaryPropertyDialog.js';
import { SummaryTable } from './SummaryTable.js';
import { useResolvedAdapter, useScopedRows } from './useScopedRows.js';
import './panels.css';
import { Badge } from '../ui/Badge.js';
import { Button } from '../ui/Button.js';
import { Card, CardHeader, CardTitle } from '../ui/Card.js';
import { IconButton } from '../ui/IconButton.js';
import { Input } from '../ui/Input.js';

export interface SummaryModel {
  label: string;
  tooltip: string;
}

export interface ModelSummaryPanelProps {
  adapter?: ViewerAdapter | null;
  model?: SummaryModel | null;
  panel?: PanelId;
  title?: string;
  className?: string;
  collapsed?: boolean;
  defaultCollapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
  toggleable?: boolean;
  onOpenSettings?: () => void;
}

const EMPTY: SummaryEntry[] = [];
export const STACKED_ROW_LIMIT = 12;

export function ModelSummaryPanel({
  adapter,
  model,
  panel = SUMMARY_PANEL,
  title,
  className,
  collapsed,
  defaultCollapsed = false,
  onCollapsedChange,
  toggleable = true,
  onOpenSettings,
}: ModelSummaryPanelProps) {
  const t = useT();
  const uid = useId();
  const { language } = useSettings().settings;
  const [innerCollapsed, setInnerCollapsed] = useState(defaultCollapsed);
  const isCollapsed = collapsed ?? innerCollapsed;
  const [showAll, setShowAll] = useState(false);
  const resolved = useResolvedAdapter(adapter);
  const { spec, setSpec, scope } = useSummarySpec(panel);
  const { properties: propertyNames, view, action } = spec;
  const setProperties = (properties: readonly string[]) =>
    setSpec((prev) => ({ ...prev, properties }));
  const readNames = useMemo(
    () => summaryReadProperties(propertyNames, view.columns),
    [propertyNames, view.columns],
  );
  const state = useScopedRows(resolved, {
    names: readNames,
    autoRefresh: view.autoRefresh,
    ...(scope ? { models: scope } : {}),
  });
  const sourceRows = state.rows.length > 0 ? state.rows : state.partialRows;
  const effectiveProperties = useMemo(
    () => resolveSummaryProperties(sourceRows, propertyNames),
    [sourceRows, propertyNames],
  );
  const partialEntries = useMemo(
    () =>
      state.partialRows.length > 0
        ? summarize(state.partialRows, effectiveProperties)
        : EMPTY,
    [state.partialRows, effectiveProperties],
  );
  const entries = useMemo(
    () =>
      state.rows.length > 0
        ? summarize(state.rows, effectiveProperties)
        : partialEntries,
    [state.rows, effectiveProperties, partialEntries],
  );

  const [active, setActive] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const shown = useMemo(() => viewEntries(entries, view), [entries, view]);
  const shares = useMemo(
    () => emptyShares(entries).filter((share) => share.percent > 0),
    [entries],
  );
  const setView = (next: SummaryView) =>
    setSpec((prev) => ({ ...prev, view: next }));
  const patch = (next: Partial<SummaryView>) => setView({ ...view, ...next });
  const full =
    propertyNames.length >= MAX_SUMMARY_ROWS &&
    view.columns.length >= MAX_SUMMARY_COLUMNS;
  const openAdd = (initial?: {
    property: string;
    aggregate: SummaryAggregate;
  }) =>
    openSummaryProperty({
      adapter: resolved,
      properties: effectiveProperties,
      view,
      role: 'column',
      ...(initial ? { initial } : {}),
      apply: (next) => {
        setProperties(next.properties);
        setView(next.view);
      },
    });

  const pick = (entry: SummaryEntry) => {
    if (!resolved) return;
    runElementAction(
      resolved,
      action,
      itemsWithValues(state.rows, entry.property, new Set([entry.value])),
    );
    setActive(entryKey(entry));
  };

  const table = () => summaryTable(shown, view, sourceRows, language);
  const copyTable = async () => {
    const { header, rows } = table();
    setNotice(
      (await writeClipboard(toDelimited(header, rows, '\t')))
        ? t('modelSummary.copied', {
            count: rows.length,
            num: formatCount(rows.length, language),
          })
        : t('modelSummary.copyFailed'),
    );
  };
  const downloadCsv = () => {
    const { header, rows } = table();
    saveBlob(
      new Blob(['\uFEFF', toDelimited(header, rows, ',')], {
        type: 'text/csv;charset=utf-8',
      }),
      applyNamePattern('{model}-summary', model?.label ?? 'model', 'csv'),
    );
  };

  const toggle = () => {
    const next = !isCollapsed;
    if (collapsed === undefined) setInnerCollapsed(next);
    onCollapsedChange?.(next);
  };

  const sectionRef = useRef<HTMLElement>(null);
  const [controls, setControls] = useState<boolean>();
  const quick = useQuickSettings(sectionRef, controls, setControls);

  const bodyId = `${uid}-body`;
  const titleId = `${uid}-title`;
  const shownTitle = title ?? t('modelSummary.title');
  const toggleLabel = isCollapsed
    ? t('panel.expand', { title: shownTitle })
    : t('panel.collapse', { title: shownTitle });

  return (
    <Card
      ref={sectionRef}
      className={`bsh-summary ${className ?? ''}`.trim()}
      aria-labelledby={titleId}
      data-collapsed={isCollapsed}
      data-compact={!isCollapsed && !quick.open}
      data-density={view.density}
      data-rows-collapsed={
        !showAll &&
        (view.layout === 'pivot' ? false : shown.length > STACKED_ROW_LIMIT)
      }
    >
      <CardHeader className="bsh-summary__header">
        <CardTitle id={titleId} className="bsh-summary__title">
          {shownTitle}
          {model ? (
            <span className="bsh-summary__model" title={model.tooltip}>
              <span className="bsh-sr-only">: </span>
              {model.label}
            </span>
          ) : null}
        </CardTitle>
        {toggleable ? (
          <IconButton
            label={toggleLabel}
            tooltip
            className="bsh-summary__toggle"
            aria-expanded={!isCollapsed}
            aria-controls={bodyId}
            onClick={toggle}
          >
            <Icon
              name="chevron"
              size={16}
              className="bsh-summary__toggle-icon"
              data-expanded={!isCollapsed}
            />
          </IconButton>
        ) : null}
        {isCollapsed ? null : (
          <QuickSettings
            label={t('modelSummary.controls')}
            open={quick.open}
            onToggle={quick.toggle}
          >
            <ModelScopeSelect
              state={state.models}
              label={t('modelSummary.scopeLabel')}
            />
            <Button
              className="bsh-summary__add"
              disabled={full}
              title={
                full
                  ? t('modelSummary.full', {
                      rows: MAX_SUMMARY_ROWS,
                      columns: MAX_SUMMARY_COLUMNS,
                    })
                  : undefined
              }
              onClick={() => openAdd()}
            >
              <Icon name="plus" size={14} />
              <span className="bsh-summary__add-label">
                {t('modelSummary.addProperty')}
              </span>
            </Button>
            <Button
              className="bsh-summary__refresh"
              onClick={state.refresh}
              disabled={!resolved}
            >
              {t('common.refresh')}
            </Button>
            {onOpenSettings ? (
              <IconButton
                label={t('modelSummary.settings')}
                tooltip
                onClick={onOpenSettings}
              >
                <Icon name="settings" size={16} />
              </IconButton>
            ) : null}
          </QuickSettings>
        )}
      </CardHeader>
      <div
        id={bodyId}
        className="bsh-summary__wrap"
        inert={isCollapsed}
        aria-hidden={isCollapsed || undefined}
      >
        <div className="bsh-summary__body">
          {!resolved && (
            <StateBlock
              variant="empty"
              title={t('modelSummary.noModelTitle')}
              message={t('modelSummary.noModelMessage')}
            />
          )}
          <ScopedRowsStatus state={state} resolved={resolved} />
          {resolved &&
            state.status === 'loading' &&
            state.total === 0 &&
            entries.length === 0 && <StateBlock variant="loading" rows={5} />}
          {state.status === 'ready' &&
            entries.length === 0 &&
            !state.pending && (
              <StateBlock
                variant="empty"
                title={t('modelSummary.noElementsTitle')}
                message={t('modelSummary.noElementsMessage')}
                action={{ label: t('common.refresh'), onClick: state.refresh }}
              />
            )}
          {entries.length > 0 && (
            <div className="bsh-summary__tools">
              {view.layout === 'pivot' ? null : (
                <Input
                  type="search"
                  aria-label={t('modelSummary.filterRows')}
                  placeholder={t('common.filter')}
                  value={view.text}
                  onChange={(e) => patch({ text: e.target.value })}
                />
              )}
              <PaneActionsMenu
                label={t('modelSummary.actions')}
                actions={() => [
                  {
                    id: 'copy',
                    label: t('modelSummary.copyTable'),
                    onSelect: copyTable,
                  },
                  {
                    id: 'csv',
                    label: t('modelSummary.downloadCsv'),
                    onSelect: downloadCsv,
                  },
                  { kind: 'separator', id: 'viewer-sep' },
                  {
                    id: 'show-all',
                    label: t('modelSummary.showAllElements'),
                    disabled: !resolved,
                    onSelect: () => resolved && showAllElements(resolved),
                  },
                ]}
              />
              <span role="status" className="bsh-summary__notice">
                {notice}
              </span>
              {shares.length > 0 && (
                <ul
                  className="bsh-summary__shares"
                  aria-label={t('modelSummary.emptyValues')}
                >
                  {shares.map((share) => (
                    <li key={share.property}>
                      <Badge
                        variant="chip"
                        render={<button type="button" />}
                        className="bsh-summary__share"
                        title={t('modelSummary.addAsColumn')}
                        onClick={() =>
                          openAdd({
                            property: share.property,
                            aggregate: 'filled',
                          })
                        }
                      >
                        <span className="bsh-sr-only">
                          {t('modelSummary.addAsColumnPrefix')}
                        </span>
                        {t('modelSummary.emptyShare', {
                          property: share.property,
                          percent: formatPercent(share.percent),
                        })}
                      </Badge>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {entries.length > 0 && view.columns.length === 0 ? (
            <p className="bsh-summary__hint">
              <span>{t('modelSummary.addColumnHint')}</span>
              <Button onClick={() => openAdd()}>
                {t('modelSummary.addColumn')}
              </Button>
            </p>
          ) : null}
          {entries.length > 0 &&
            shown.length === 0 &&
            view.layout !== 'pivot' && (
              <StateBlock
                variant="empty"
                compact
                title={t('modelSummary.noRowsTitle')}
                message={t('modelSummary.noRowsMessage')}
              />
            )}
          {(view.layout === 'pivot'
            ? entries.length > 0
            : shown.length > 0) && (
            <SummaryTable
              entries={shown}
              activeKey={active}
              onPick={pick}
              view={view}
              propertyNames={effectiveProperties}
              rows={sourceRows}
              onTitleChange={(property, title) =>
                patch({
                  titles: { ...view.titles, [property]: title },
                })
              }
            />
          )}
          {shown.length > STACKED_ROW_LIMIT && (
            <Button
              className="summary-toggle"
              aria-expanded={showAll}
              onClick={() => setShowAll((value) => !value)}
            >
              {showAll
                ? t('modelSummary.showFewer')
                : t('modelSummary.showAll', {
                    count: shown.length,
                    num: formatCount(shown.length, language),
                  })}
            </Button>
          )}
        </div>
      </div>
    </Card>
  );
}
