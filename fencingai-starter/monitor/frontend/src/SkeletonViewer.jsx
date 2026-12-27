import React, { useEffect, useState } from "react";
import styled from "styled-components";
import { Button, Card, Muted, Row, theme } from "./styles.js";

const Svg = styled.svg`
  width: 100%; max-width: 640px; background: #0b1015; border-radius: 12px; border: 1px solid ${theme.line};
`;

const PERSON_COLORS = [theme.accent, theme.watch, theme.good];

function SkeletonSvg({ data, mode }) {
  const W = data.width || 1280;
  const H = data.height || 720;
  const people = [{ ...data, person: data.person }, ...(data.others || [])];
  if (mode === "2d") {
    return (
      <Svg viewBox={`0 0 ${W} ${H}`}>
        {people.map((p, pi) => {
          const pts = p.joints_2d || [];
          const color = PERSON_COLORS[(p.person - 1) % PERSON_COLORS.length];
          return (
            <g key={pi}>
              {(data.skeleton || []).map(([a, b], i) =>
                pts[a] && pts[b] && pts[a][0] != null && pts[b][0] != null ? (
                  <line key={i} x1={pts[a][0]} y1={pts[a][1]} x2={pts[b][0]} y2={pts[b][1]} stroke={color} strokeWidth={5} strokeLinecap="round" />
                ) : null
              )}
              {pts.map((pt, i) => (pt && pt[0] != null ? <circle key={i} cx={pt[0]} cy={pt[1]} r={6} fill="#fff" /> : null))}
              {p.sword_2d && p.sword_2d[0] && p.sword_2d[0][0] != null && (
                <line x1={p.sword_2d[0][0]} y1={p.sword_2d[0][1]} x2={p.sword_2d[1][0]} y2={p.sword_2d[1][1]} stroke={theme.flag} strokeWidth={4} />
              )}
            </g>
          );
        })}
      </Svg>
    );
  }
  // side view from 3D: horizontal axis = z (facing direction at frame 0), vertical = y (up)
  const all = people.flatMap((p) => (p.joints_3d || []).filter((j) => j && j[0] != null));
  if (!all.length) return <Muted>No joints detected in this frame.</Muted>;
  const zs = all.map((j) => j[2]);
  const ys = all.map((j) => j[1]);
  const zmin = Math.min(...zs) - 0.4, zmax = Math.max(...zs) + 0.4;
  const ymin = Math.min(0, ...ys) - 0.1, ymax = Math.max(...ys) + 0.3;
  const VW = 640, VH = 400;
  const scale = Math.min(VW / (zmax - zmin), VH / (ymax - ymin));
  const X = (z) => (z - zmin) * scale + (VW - (zmax - zmin) * scale) / 2;
  const Y = (y) => VH - (y - ymin) * scale - 10;
  return (
    <Svg viewBox={`0 0 ${VW} ${VH}`}>
      <line x1={0} y1={Y(0)} x2={VW} y2={Y(0)} stroke={theme.line} strokeWidth={2} />
      {people.map((p, pi) => {
        const pts = p.joints_3d || [];
        const color = PERSON_COLORS[(p.person - 1) % PERSON_COLORS.length];
        return (
          <g key={pi}>
            {(data.skeleton || []).map(([a, b], i) =>
              pts[a] && pts[b] && pts[a][1] != null && pts[b][1] != null ? (
                <line key={i} x1={X(pts[a][2])} y1={Y(pts[a][1])} x2={X(pts[b][2])} y2={Y(pts[b][1])} stroke={color} strokeWidth={4} strokeLinecap="round" />
              ) : null
            )}
            {pts.map((pt, i) => (pt && pt[1] != null ? <circle key={i} cx={X(pt[2])} cy={Y(pt[1])} r={4} fill="#fff" /> : null))}
            {p.sword_3d && p.sword_3d[0] && p.sword_3d[0][1] != null && (
              <line x1={X(p.sword_3d[0][2])} y1={Y(p.sword_3d[0][1])} x2={X(p.sword_3d[1][2])} y2={Y(p.sword_3d[1][1])} stroke={theme.flag} strokeWidth={3} />
            )}
          </g>
        );
      })}
    </Svg>
  );
}

export default function SkeletonViewer({ analysisId, frameCount, peopleCount }) {
  const [frame, setFrame] = useState(0);
  const [person, setPerson] = useState(1);
  const [mode, setMode] = useState("2d");
  const [data, setData] = useState(null);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    let alive = true;
    fetch(`/api/analysis/${analysisId}/skeleton?frame=${frame}&person=${person}`)
      .then((r) => r.json())
      .then((d) => alive && setData(d))
      .catch(() => {});
    return () => { alive = false; };
  }, [analysisId, frame, person]);

  useEffect(() => {
    if (!playing) return;
    const id = setInterval(() => setFrame((f) => (f + 1) % Math.max(1, frameCount)), 1000 / 30);
    return () => clearInterval(id);
  }, [playing, frameCount]);

  return (
    <Card>
      <h2>Skeleton viewer</h2>
      <Row>
        <Button onClick={() => setPlaying((p) => !p)}>{playing ? "Pause" : "Play"}</Button>
        <input type="range" min={0} max={Math.max(0, frameCount - 1)} value={frame}
          onChange={(e) => setFrame(Number(e.target.value))} style={{ flex: 1, minWidth: 200 }} />
        <span>frame {frame}{data ? ` · ${data.t}s` : ""}</span>
        {peopleCount > 1 && (
          <select value={person} onChange={(e) => setPerson(Number(e.target.value))}>
            {Array.from({ length: peopleCount }, (_, i) => <option key={i} value={i + 1}>Person {i + 1}</option>)}
          </select>
        )}
        <Button onClick={() => setMode("2d")} $primary={mode === "2d"}>Video view (2D)</Button>
        <Button onClick={() => setMode("3d")} $primary={mode === "3d"}>Side view (3D)</Button>
      </Row>
      <div style={{ marginTop: 12 }}>{data ? <SkeletonSvg data={data} mode={mode} /> : <Muted>Loading…</Muted>}</div>
      <Muted>Drag the slider to pick a frame. In the video view the joints are drawn where they appear in the picture.</Muted>
    </Card>
  );
}
