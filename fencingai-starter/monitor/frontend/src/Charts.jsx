import React from "react";
import { CartesianGrid, Legend, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import styled from "styled-components";
import { Muted, theme } from "./styles.js";

const Box = styled.div`
  background: ${theme.panel2}; border-radius: 10px; padding: 10px 6px 4px;
  .cap { color: ${theme.muted}; font-size: 12px; margin: 0 0 4px 10px; }
`;

const COLORS = [theme.accent, theme.watch, theme.good, theme.flag, "#b892ff"];

// lines: [{ data: [{t, v}], key?, name }] — merged on t
export function TimeChart({ title, lines, height = 200, markers = [], yLabel }) {
  const map = new Map();
  lines.forEach((ln, idx) => {
    (ln.data || []).forEach((pt) => {
      const row = map.get(pt.t) || { t: pt.t };
      row["s" + idx] = pt.v;
      map.set(pt.t, row);
    });
  });
  const data = [...map.values()].sort((a, b) => a.t - b.t);
  if (!data.length) return <Muted>No data.</Muted>;
  return (
    <Box>
      {title && <p className="cap">{title}{yLabel ? ` (${yLabel})` : ""}</p>}
      <ResponsiveContainer width="100%" height={height}>
        <LineChart data={data} margin={{ top: 6, right: 16, bottom: 4, left: -10 }}>
          <CartesianGrid stroke={theme.line} strokeDasharray="3 3" />
          <XAxis dataKey="t" type="number" domain={["dataMin", "dataMax"]} tick={{ fill: theme.muted, fontSize: 11 }}
            tickFormatter={(v) => `${v}s`} />
          <YAxis tick={{ fill: theme.muted, fontSize: 11 }} domain={["auto", "auto"]} />
          <Tooltip contentStyle={{ background: theme.panel, border: `1px solid ${theme.line}` }}
            labelFormatter={(v) => `${v} s`} />
          {lines.length > 1 && <Legend wrapperStyle={{ fontSize: 12 }} />}
          {markers.map((m, i) => (
            <ReferenceLine key={i} x={m.t} stroke={theme[m.severity] || theme.flag} strokeDasharray="2 3" />
          ))}
          {lines.map((ln, idx) => (
            <Line key={idx} type="monotone" dataKey={"s" + idx} name={ln.name || title} dot={false}
              stroke={COLORS[idx % COLORS.length]} strokeWidth={2} isAnimationActive={false} connectNulls />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </Box>
  );
}

export function TrendChart({ title, points, height = 200 }) {
  const data = (points || []).map((p, i) => ({
    i: i + 1,
    label: new Date(p.t * 1000).toLocaleString(),
    v: p.v,
  }));
  if (!data.length) return <Muted>No sessions yet.</Muted>;
  return (
    <Box>
      <p className="cap">{title}</p>
      <ResponsiveContainer width="100%" height={height}>
        <LineChart data={data} margin={{ top: 6, right: 16, bottom: 4, left: -10 }}>
          <CartesianGrid stroke={theme.line} strokeDasharray="3 3" />
          <XAxis dataKey="i" tick={{ fill: theme.muted, fontSize: 11 }} label={{ value: "session #", fill: theme.muted, fontSize: 11, position: "insideBottom", dy: 8 }} />
          <YAxis tick={{ fill: theme.muted, fontSize: 11 }} domain={["auto", "auto"]} />
          <Tooltip contentStyle={{ background: theme.panel, border: `1px solid ${theme.line}` }}
            labelFormatter={(i) => `Session ${i}: ${data[i - 1]?.label || ""}`} />
          <Line type="monotone" dataKey="v" name={title} stroke={theme.accent} strokeWidth={2} isAnimationActive={false} connectNulls />
        </LineChart>
      </ResponsiveContainer>
    </Box>
  );
}
