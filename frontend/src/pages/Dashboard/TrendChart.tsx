import { theme } from 'antd';
import dayjs from 'dayjs';
import { useEffect, useId, useRef, useState } from 'react';
import type { DashboardTrendPoint } from '@/services/EADAF/api/dashboard';

const DEFAULT_WIDTH = 720;
const HEIGHT = 210;
const PADDING = { top: 16, right: 12, bottom: 30, left: 36 };
const SERIES = [
  { key: 'entities' as const, label: '数据模型', color: '#1677ff' },
  { key: 'apiServices' as const, label: 'API 服务', color: '#13c2c2' },
];

type TrendChartProps = {
  points: DashboardTrendPoint[];
};

/**
 * 轻量 SVG 趋势图：不引图表库，避免“登录后第一页”为一张图下载几百 KB。
 * 宽度按容器实测后 1:1 绘制，圆点不会被非等比缩放拉成椭圆。
 * 两个系列共用一条 Y 轴（都是“新增个数”，量纲一致）。
 */
export default function TrendChart({ points }: TrendChartProps) {
  const { token } = theme.useToken();
  const rawId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(DEFAULT_WIDTH);

  useEffect(() => {
    const element = containerRef.current;
    if (!element || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver((entries) => {
      const next = entries[0]?.contentRect?.width;
      if (next && next > 0) setWidth(Math.max(320, next));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const totals = points.reduce((sum, point) => sum + point.entities + point.apiServices, 0);
  if (!points.length || totals === 0) {
    return (
      <div
        ref={containerRef}
        style={{
          height: HEIGHT,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: token.colorTextTertiary,
          fontSize: token.fontSize,
        }}
      >
        近 {points.length || 14} 天没有新增数据模型或 API 服务
      </div>
    );
  }

  const innerWidth = width - PADDING.left - PADDING.right;
  const innerHeight = HEIGHT - PADDING.top - PADDING.bottom;
  const maxValue = Math.max(1, ...points.flatMap((point) => [point.entities, point.apiServices]));
  const stepX = points.length > 1 ? innerWidth / (points.length - 1) : 0;
  const xOf = (index: number) => PADDING.left + index * stepX;
  const yOf = (value: number) => PADDING.top + innerHeight - (value / maxValue) * innerHeight;
  const baseline = PADDING.top + innerHeight;

  const linePath = (key: 'entities' | 'apiServices') =>
    points
      .map(
        (point, index) =>
          `${index === 0 ? 'M' : 'L'} ${xOf(index).toFixed(1)} ${yOf(point[key]).toFixed(1)}`,
      )
      .join(' ');

  const areaPath = (key: 'entities' | 'apiServices') =>
    `${linePath(key)} L ${xOf(points.length - 1).toFixed(1)} ${baseline} L ${xOf(0).toFixed(1)} ${baseline} Z`;

  const yTicks = [0, maxValue / 2, maxValue];

  return (
    <div className="dashboard-trend" ref={containerRef}>
      <div className="dashboard-trend__legend">
        {SERIES.map((series) => (
          <span key={series.key} className="dashboard-trend__legend-item">
            <i style={{ backgroundColor: series.color }} />
            {series.label}
          </span>
        ))}
        <span className="dashboard-trend__legend-total">合计 {totals} 个</span>
      </div>

      <svg
        className="dashboard-trend__chart"
        viewBox={`0 0 ${width} ${HEIGHT}`}
        width="100%"
        height={HEIGHT}
        role="img"
        aria-label="近 14 天数据模型与 API 服务新增趋势"
      >
        <defs>
          {SERIES.map((series) => (
            <linearGradient
              key={series.key}
              id={`${rawId}-${series.key}`}
              x1="0"
              y1="0"
              x2="0"
              y2="1"
            >
              <stop offset="0%" stopColor={series.color} stopOpacity={0.22} />
              <stop offset="100%" stopColor={series.color} stopOpacity={0.02} />
            </linearGradient>
          ))}
        </defs>

        {yTicks.map((tick) => (
          <g key={tick}>
            <line
              x1={PADDING.left}
              x2={width - PADDING.right}
              y1={yOf(tick)}
              y2={yOf(tick)}
              stroke={token.colorSplit}
              strokeDasharray={tick === 0 ? undefined : '4 6'}
            />
            <text
              x={PADDING.left - 8}
              y={yOf(tick)}
              textAnchor="end"
              dominantBaseline="middle"
              fill={token.colorTextTertiary}
              fontSize={11}
            >
              {Math.round(tick)}
            </text>
          </g>
        ))}

        {SERIES.map((series) => (
          <path
            key={`area-${series.key}`}
            d={areaPath(series.key)}
            fill={`url(#${rawId}-${series.key})`}
            stroke="none"
          />
        ))}
        {SERIES.map((series) => (
          <path
            key={`line-${series.key}`}
            d={linePath(series.key)}
            fill="none"
            stroke={series.color}
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        ))}

        {points.map((point, index) => {
          // 末尾两个点挨得太近时跳过倒数第二个标签，避免 12/05 12/06 挤在一起
          const showLabel =
            index === 0 ||
            index === points.length - 1 ||
            (index % 3 === 0 && points.length - 1 - index > 1);
          return (
            <g key={point.date}>
              {SERIES.map((series) => (
                <circle
                  key={series.key}
                  cx={xOf(index)}
                  cy={yOf(point[series.key])}
                  r={2.5}
                  fill={token.colorBgContainer}
                  stroke={series.color}
                  strokeWidth={1.5}
                >
                  <title>
                    {`${dayjs(point.date).format('M月D日')} · ${series.label} ${point[series.key]} 个`}
                  </title>
                </circle>
              ))}
              {showLabel ? (
                <text
                  x={xOf(index)}
                  y={HEIGHT - 10}
                  textAnchor={
                    index === 0 ? 'start' : index === points.length - 1 ? 'end' : 'middle'
                  }
                  fill={token.colorTextTertiary}
                  fontSize={11}
                >
                  {dayjs(point.date).format('MM/DD')}
                </text>
              ) : null}
            </g>
          );
        })}
      </svg>
    </div>
  );
}
