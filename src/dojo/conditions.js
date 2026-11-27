export const RANK_METRICS = {
  gauge: { label: '魂量（%）', direction: 'gte', max: 100, code: 'g' },
  perfect: { label: '良', direction: 'gte', max: 600000, code: 'jp' },
  good: { label: '可', direction: 'lte', max: 600000, code: 'jg' },
  bad: { label: '不可', direction: 'lte', max: 600000, code: 'jb' },
  roll: { label: '连打', direction: 'gte', max: 10000000, code: 'r' },
  hit: { label: '击打数', direction: 'gte', max: 10000000, code: 'h' },
  score: { label: '分数', direction: 'gte', max: 1000000000, code: 's' },
};

export const DEFAULT_CONDITIONS = [
  { metric: 'gauge', scope: 'total', values: [80], goldValues: [80] },
  { metric: 'good', scope: 'total', values: [100], goldValues: [100] },
  { metric: 'bad', scope: 'total', values: [10], goldValues: [10] },
];

export function validateConditions({ conditions }) {
  if (conditions.length < 1 || conditions.length > 7) {
    throw new Error('请设置 1 至 7 项合格条件。');
  }
  if (
    new Set(conditions.map((condition) => condition.metric)).size !==
    conditions.length
  ) {
    throw new Error('每个指标只能设置一个条件。');
  }
  return {
    conditions: conditions.map(({ metric, scope, values, goldValues }) => {
      const spec = RANK_METRICS[metric];
      const count = scope === 'each' ? 3 : 1;
      if (
        !spec ||
        !['each', 'total'].includes(scope) ||
        (metric === 'gauge' && scope === 'each')
      ) {
        throw new Error('合格条件的指标或范围无效。');
      }
      if (
        [values, goldValues].some(
          (list) =>
            list.length !== count ||
            list.some(
              (value) =>
                !Number.isInteger(value) || value < 0 || value > spec.max,
            ),
        )
      ) {
        throw new Error(`${spec.label}阈值必须是 0 至 ${spec.max} 的整数。`);
      }
      if (
        goldValues.some((value, index) =>
          spec.direction === 'gte'
            ? value < values[index]
            : value > values[index],
        )
      ) {
        throw new Error(`${spec.label}的金合格条件不能比普通合格宽松。`);
      }
      return { metric, scope, values, goldValues, direction: spec.direction };
    }),
  };
}
