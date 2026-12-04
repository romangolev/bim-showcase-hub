import { describe, expect, it } from 'vitest';
import type { PropertyRow } from '../../shared/types.js';
import { isInternalProperty, mergeInfos } from '../viewer/propertyReads.js';
import {
  DEFAULT_DASHBOARD_PROPERTIES,
  resolveChartProperties,
} from './dashboardData.js';
import {
  addChart,
  DEFAULT_DASHBOARD_VIEW,
  materializeCharts,
  patchChart,
} from './dashboardPresets.js';
import {
  COUNT_COLUMN,
  DEFAULT_SUMMARY_PROPERTIES,
  IFC_SUMMARY_PROPERTIES,
  resolveSummaryProperties,
  summaryReadProperties,
} from './modelSummary.js';

const IFC4_ROWS: PropertyRow[] = [
  {
    dbId: 1,
    name: 'Wall-01',
    properties: {
      Category: null,
      Level: null,
      'Assembly Code': null,
      'Classification Code': null,
      Name: 'Wall-01',
      IfcClass: 'IfcWall',
      IfcSpatialContainer: 'Ground Floor',
      Material: 'Concrete',
      ObjectType: 'Basic Wall',
    },
  },
  {
    dbId: 2,
    name: 'Door-01',
    properties: {
      Category: null,
      Level: null,
      'Assembly Code': null,
      'Classification Code': null,
      Name: 'Door-01',
      IfcClass: 'IfcDoor',
      IfcSpatialContainer: 'Level 1',
      Material: 'Timber',
      ObjectType: 'Single Flush',
    },
  },
];

const REVIT_ROWS: PropertyRow[] = [
  {
    dbId: 10,
    name: 'Basic Wall',
    properties: {
      Category: 'Walls',
      Level: 'Level 1',
      'Assembly Code': 'B2010',
      'Classification Code': '21-01',
      Name: 'Basic Wall',
      IfcClass: null,
      IfcSpatialContainer: null,
      Material: null,
    },
  },
];

describe('internal viewer property filtering', () => {
  it('detects __-prefixed categories and names', () => {
    expect(
      isInternalProperty({ category: '__node_flags__', name: 'node_flags' }),
    ).toBe(true);
    expect(isInternalProperty({ category: '__parent__', name: 'parent' })).toBe(
      true,
    );
    expect(isInternalProperty({ category: 'Other', name: '__ref__' })).toBe(
      true,
    );
    expect(isInternalProperty({ category: 'IFC', name: 'IfcClass' })).toBe(
      false,
    );
  });

  it('drops internal properties in mergeInfos', () => {
    expect(
      mergeInfos([
        [
          { category: '__node_flags__', name: 'node_flags' },
          { category: '__parent__', name: 'parent' },
          { category: 'Other', name: '__hidden__' },
          { category: 'IFC', name: 'IfcClass' },
        ],
      ]),
    ).toEqual([{ category: 'IFC', name: 'IfcClass' }]);
  });
});

describe('Dashboard IFC fallback and addChart', () => {
  it('resolves distinct IFC properties when default Revit properties are absent', () => {
    const resolved = resolveChartProperties(
      IFC4_ROWS,
      DEFAULT_DASHBOARD_VIEW.charts,
      DEFAULT_DASHBOARD_PROPERTIES,
    );
    expect(resolved).toEqual(['IfcClass', 'IfcSpatialContainer']);
  });

  it('keeps Revit properties unchanged when present', () => {
    const resolved = resolveChartProperties(
      REVIT_ROWS,
      DEFAULT_DASHBOARD_VIEW.charts,
      DEFAULT_DASHBOARD_PROPERTIES,
    );
    expect(resolved).toEqual(['Category', 'Category']);
  });

  it('keeps per-chart null when another configured chart already has data', () => {
    const resolved = resolveChartProperties(
      [{ dbId: 1, name: 'Wall', properties: { Category: 'Walls' } }],
      [{ property: 'Level' }, { property: 'Category' }],
      ['Category', 'Level'],
    );
    expect(resolved).toEqual([null, 'Category']);
  });

  it('picks an unused available property in addChart instead of copying absent Category', () => {
    const next = addChart(DEFAULT_DASHBOARD_VIEW, [
      'IfcClass',
      'IfcSpatialContainer',
      'Material',
    ]);
    expect(next.charts[next.charts.length - 1]?.property).toBe('IfcClass');

    const third = addChart(next, [
      'IfcClass',
      'IfcSpatialContainer',
      'Material',
    ]);
    expect(third.charts[third.charts.length - 1]?.property).toBe(
      'IfcSpatialContainer',
    );
  });

  it('preserves existing addChart behavior when available is omitted', () => {
    const next = addChart(DEFAULT_DASHBOARD_VIEW);
    expect(next.charts[next.charts.length - 1]?.property).toBe('Category');
  });

  it('materializes fallback IFC charts before addChart so existing charts stay intact', () => {
    const resolved = resolveChartProperties(
      IFC4_ROWS,
      DEFAULT_DASHBOARD_VIEW.charts,
      DEFAULT_DASHBOARD_PROPERTIES,
    );
    const materialized = materializeCharts(DEFAULT_DASHBOARD_VIEW, resolved, [
      'IfcClass',
      'IfcSpatialContainer',
      'Material',
      'ObjectType',
    ]);
    const next = addChart(materialized, ['Material', 'ObjectType']);
    expect(next.charts.map((c) => c.property)).toEqual([
      'IfcClass',
      'IfcSpatialContainer',
      'Material',
    ]);
    expect(next.properties).toContain('IfcClass');
    expect(next.properties).toContain('Material');
    expect(
      resolveChartProperties(IFC4_ROWS, next.charts, next.properties),
    ).toEqual(['IfcClass', 'IfcSpatialContainer', 'Material']);
  });

  it('materializes fallback IFC charts before patchChart so other charts stay intact', () => {
    const resolved = resolveChartProperties(
      IFC4_ROWS,
      DEFAULT_DASHBOARD_VIEW.charts,
      DEFAULT_DASHBOARD_PROPERTIES,
    );
    const materialized = materializeCharts(DEFAULT_DASHBOARD_VIEW, resolved, [
      'IfcClass',
      'IfcSpatialContainer',
      'Material',
    ]);
    const next = patchChart(materialized, 'c1', { property: 'Material' });
    expect(next.charts.map((c) => c.property)).toEqual([
      'Material',
      'IfcSpatialContainer',
    ]);
    expect(
      resolveChartProperties(IFC4_ROWS, next.charts, next.properties),
    ).toEqual(['Material', 'IfcSpatialContainer']);
  });

  it('does not override custom dashboard charts when property is missing', () => {
    const rows: PropertyRow[] = [
      {
        dbId: 1,
        name: 'Wall-01',
        properties: {
          Category: null,
          FireRating: null,
          Material: 'Concrete',
        },
      },
    ];
    expect(
      resolveChartProperties(
        rows,
        [{ property: 'FireRating' }],
        ['FireRating'],
      ),
    ).toEqual([null]);
    expect(
      resolveChartProperties(
        rows,
        [{ property: 'FireRating' }],
        DEFAULT_DASHBOARD_PROPERTIES,
      ),
    ).toEqual([null]);
    expect(
      resolveChartProperties(
        IFC4_ROWS,
        [{ property: 'FireRating' }],
        DEFAULT_DASHBOARD_PROPERTIES,
      ),
    ).toEqual([null]);
  });

  it('does not fall back to Material on non-IFC models without IfcClass', () => {
    const rows: PropertyRow[] = [
      {
        dbId: 1,
        name: 'Wall-01',
        properties: {
          Category: null,
          Level: null,
          Material: 'Concrete',
        },
      },
    ];
    expect(
      resolveChartProperties(
        rows,
        DEFAULT_DASHBOARD_VIEW.charts,
        DEFAULT_DASHBOARD_PROPERTIES,
      ),
    ).toEqual([null, null]);
  });
});

describe('Model Summary IFC defaults', () => {
  it('includes IFC candidates in read properties when using defaults', () => {
    expect(
      summaryReadProperties(DEFAULT_SUMMARY_PROPERTIES, [COUNT_COLUMN]),
    ).toEqual([...DEFAULT_SUMMARY_PROPERTIES, ...IFC_SUMMARY_PROPERTIES]);
  });

  it('does not add IFC candidates when user customized summary properties', () => {
    expect(summaryReadProperties(['CustomProp'], [COUNT_COLUMN])).toEqual([
      'CustomProp',
    ]);
  });

  it('switches default summary properties to IFC properties on IFC4 models', () => {
    expect(
      resolveSummaryProperties(IFC4_ROWS, DEFAULT_SUMMARY_PROPERTIES),
    ).toEqual(IFC_SUMMARY_PROPERTIES);
  });

  it('keeps Revit summary defaults when Revit markers exist', () => {
    expect(
      resolveSummaryProperties(REVIT_ROWS, DEFAULT_SUMMARY_PROPERTIES),
    ).toEqual(DEFAULT_SUMMARY_PROPERTIES);
    expect(
      resolveSummaryProperties(
        [
          {
            dbId: 1,
            name: 'Wall',
            properties: { Category: 'Walls', IfcClass: 'IfcWall' },
          },
        ],
        DEFAULT_SUMMARY_PROPERTIES,
      ),
    ).toEqual(DEFAULT_SUMMARY_PROPERTIES);
  });

  it('never overrides user-customized summary properties on IFC models', () => {
    const custom = ['Assembly Code', 'Name'];
    expect(resolveSummaryProperties(IFC4_ROWS, custom)).toEqual(custom);
  });
});
