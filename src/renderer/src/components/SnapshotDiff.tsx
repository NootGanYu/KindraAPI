import { candidateDiff } from './candidateDiff'
import ComparisonSplit from './ComparisonSplit'

export default function SnapshotDiff({ before, after, beforeLabel = '基线', afterLabel = 'Agent 提案' }: { before: unknown; after: unknown; beforeLabel?: string; afterLabel?: string }): JSX.Element {
  const left = JSON.stringify(before, null, 2)
  const right = JSON.stringify(after, null, 2)
  const rows = candidateDiff(left.split('\n'), right.split('\n'))
  return <ComparisonSplit label="候选双栏差异" className="comparison-diff" columns={[
    { title: beforeLabel, text: left }, { title: afterLabel, text: right }
  ]}>
    {(['before', 'after'] as const).map(side => <pre key={side}>
      {rows.map((row, index) => {
        const changed = row.changed && row[side] !== undefined
        const number = side === 'before' ? row.beforeNumber : row.afterNumber
        const marker = changed ? (side === 'before' ? '- ' : '+ ') : '  '
        return <div key={index} data-diff={changed ? (side === 'before' ? 'removed' : 'added') : 'same'}
          data-prefix={String(number ?? '').padStart(3) + ' ' + marker}>{row[side] ?? ' '}</div>
      })}
    </pre>)}
  </ComparisonSplit>
}
