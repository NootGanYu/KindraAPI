import type { MermaidConfig } from 'mermaid'

/** 应用内、分享页与离线导出共用的 Mermaid 配置。 */
export const MERMAID_MAX_TEXT_SIZE = 50_000

export const MERMAID_CONFIG: MermaidConfig = {
  startOnLoad: false,
  securityLevel: 'strict',
  suppressErrorRendering: true,
  htmlLabels: false,
  flowchart: { htmlLabels: false },
  theme: 'base',
  // 对齐 theme.ts / global.css 的金色与米色板。
  themeVariables: {
    fontFamily:
      "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', 'Segoe UI', sans-serif",
    fontSize: '13px',
    background: '#ffffff',
    primaryColor: '#f7f3ea',
    primaryTextColor: '#2c2214',
    primaryBorderColor: '#8a6b3b',
    secondaryColor: '#efe5d2',
    secondaryTextColor: '#2c2214',
    secondaryBorderColor: '#d9c7a5',
    tertiaryColor: '#faf8f3',
    tertiaryTextColor: '#2c2214',
    tertiaryBorderColor: '#e8e2d7',
    lineColor: '#8a6b3b',
    textColor: '#2c2214',
    mainBkg: '#faf8f3',
    nodeBorder: '#8a6b3b',
    clusterBkg: '#f7f3ea',
    clusterBorder: '#d9c7a5',
    titleColor: '#2c2214',
    edgeLabelBackground: '#fffdf8',
    noteBkgColor: '#f7f3ea',
    noteTextColor: '#2c2214',
    noteBorderColor: '#d9c7a5',
    actorBkg: '#f7f3ea',
    actorBorder: '#8a6b3b',
    actorTextColor: '#2c2214',
    signalColor: '#8a6b3b',
    signalTextColor: '#2c2214',
    labelBoxBkgColor: '#f7f3ea',
    labelBoxBorderColor: '#d9c7a5',
    labelTextColor: '#2c2214',
    loopTextColor: '#2c2214',
    activationBkgColor: '#efe5d2',
    activationBorderColor: '#8a6b3b',
    sequenceNumberColor: '#ffffff'
  },
  maxTextSize: MERMAID_MAX_TEXT_SIZE,
  maxEdges: 500,
  secure: [
    'secure',
    'securityLevel',
    'startOnLoad',
    'maxTextSize',
    'maxEdges',
    'suppressErrorRendering',
    'htmlLabels',
    'flowchart',
    'themeCSS',
    'dompurifyConfig'
  ]
}
