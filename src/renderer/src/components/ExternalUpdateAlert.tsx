import type { CSSProperties } from 'react'
import { Alert, Button } from 'antd'

interface Props {
  onRefresh: () => void
  style?: CSSProperties
}

/** 有未保存修改时收到外部写入的提示条。 */
export default function ExternalUpdateAlert({ onRefresh, style }: Props): JSX.Element {
  return (
    <Alert
      type="warning"
      showIcon
      style={style}
      message="检测到外部更新，当前有未保存修改"
      action={
        <Button size="small" onClick={onRefresh}>
          刷新
        </Button>
      }
    />
  )
}
