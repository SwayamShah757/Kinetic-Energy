import React, { useEffect, useRef, useState } from "react";
import { ThemeProvider } from "styled-components";
import { TimeChart, TrendChart } from "./Charts.jsx";
import SkeletonViewer from "./SkeletonViewer.jsx";
import {
  Badge, Button, Card, Choice, DropZone, ErrorBox, Field, GlobalStyle, Grid, Header, Input, Muted,
  Page, Row, Stat, Tab, Table, Tabs, theme,
} from "./styles.js";

const fmt = (v, d = 2) => (v == null || Number.isNaN(v) ? "–" : Number(v).toFixed(d));
const STATUS_LABEL = { good: "good", watch: "watch", flag: "fix", info: "info", low: "low", medium: "medium", high: "high", none: "none" };

async function api(url, opts) {
  const r = await fetch(url, opts);
  let body = null;
  try { body = await r.json(); } catch { body = null; }
  if (!r.ok) throw new Error((body && (body.detail || body.message)) || `Request failed (${r.status})`);
  return body;
}

// ---------------- upload + model choice ----------------
function UploadPanel({ onPose, onVideo, busy, setBusy, setError }) {
  const [over, setOver] = useState(false);
  const send = async (file) => {
    if (!file) return;
    setBusy(true); setError(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await api("/api/upload", { method: "POST", body: fd });
      if (res.kind === "pose") onPose(res.analysis_id, res.report);
      else onVideo(res);
    } catch (e) { setError(e.message); }
    setBusy(false);
  };
  const loadExample = async () => {
    setBusy(true); setError(null);
    try { const res = await api("/api/example"); onPose(res.analysis_id, res.report); }
    catch (e) { setError(e.message); }
    setBusy(false);
  };
  return (
    <Card>
      <h2>1. Add a clip</h2>
      <DropZone $over={over}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); send(e.dataTransfer.files[0]); }}>
        <input type="file" accept="video/*,.json,.mp4,.mov,.m4v,.webm" onChange={(e) => send(e.target.files[0])} />
        <strong>Drop a video or a .pose.json here</strong>, or click to choose a file.
        <div style={{ marginTop: 6, fontSize: 13 }}>Videos: mp4, mov, m4v, webm. Pose results: the .pose.json from either model.</div>
      </DropZone>
      <Row style={{ marginTop: 12 }}>
        <Button onClick={loadExample} disabled={busy}>Load example pose result</Button>
        {busy && <Muted>Working…</Muted>}
      </Row>
    </Card>
  );
}

function ModelPanel({ video, onDone, setError }) {
  const [model, setModel] = useState(null);
  const [opts, setOpts] = useState({ fps: 30, people: "one", sword: false, static_cam: false, start: "", end: "" });
  const [price, setPrice] = useState(null);
  const [priceLoading, setPriceLoading] = useState(false);
  const [job, setJob] = useState(null);
  const timer = useRef(null);

  const num = (v) => (v === "" || v == null ? null : Number(v));
  const body = () => ({
    upload_id: video.upload_id, fps: Number(opts.fps) || 30, people: opts.people, sword: opts.sword,
    start: num(opts.start), end: num(opts.end),
  });

  const checkPrice = async () => {
    setPriceLoading(true); setError(null); setPrice(null);
    try { setPrice(await api("/api/price", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body()) })); }
    catch (e) { setError(e.message); }
    setPriceLoading(false);
  };

  const start = async (confirm) => {
    setError(null);
    try {
      const res = await api("/api/run", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body(), model, confirm, static_cam: opts.static_cam }),
      });
      setJob({ status: "running", started: Date.now() });
      timer.current = setInterval(async () => {
        try {
          const j = await api(`/api/jobs/${res.job_id}`);
          if (j.status === "done") { clearInterval(timer.current); setJob(null); onDone(j.analysis_id, j.report); }
          else if (j.status === "error") { clearInterval(timer.current); setJob(null); setError(j.error || "The model failed."); }
        } catch (e) { clearInterval(timer.current); setJob(null); setError(e.message); }
      }, 1500);
    } catch (e) { setError(e.message); }
  };
  useEffect(() => () => clearInterval(timer.current), []);

  const rec = video.recommendation || {};
  const tokens = price && price.price ? (price.price.tokens ?? price.price.token_cost ?? price.price.cost) : null;

  return (
    <Card>
      <h2>2. Choose a model for <em>{video.filename}</em></h2>
      <Muted>{video.duration_s ? `Length: ${video.duration_s.toFixed(1)} s. ` : ""}{rec.default}</Muted>
      <Row $align="stretch">
        <Choice $selected={model === "local"} onClick={() => { setModel("local"); setPrice(null); }}>
          <h3>Fast local model <Badge $status="good">free</Badge></h3>
          <p>{rec.local}</p>
        </Choice>
        <Choice $selected={model === "online"} onClick={() => setModel("online")}>
          <h3>Online FencingAI model <Badge $status="watch">uses tokens</Badge></h3>
          <p>{rec.online}</p>
        </Choice>
      </Row>

      {model && (
        <Row style={{ marginTop: 14 }} $align="flex-end">
          <Field>Frames per second
            <select value={opts.fps} onChange={(e) => { setOpts({ ...opts, fps: e.target.value }); setPrice(null); }}>
              {[10, 15, 24, 30].map((f) => <option key={f} value={f}>{f}</option>)}
            </select>
          </Field>
          <Field>Start (s)<Input type="number" min="0" step="0.1" value={opts.start} style={{ width: 80 }}
            onChange={(e) => { setOpts({ ...opts, start: e.target.value }); setPrice(null); }} /></Field>
          <Field>End (s)<Input type="number" min="0" step="0.1" value={opts.end} style={{ width: 80 }}
            onChange={(e) => { setOpts({ ...opts, end: e.target.value }); setPrice(null); }} /></Field>
          {model === "online" && (
            <>
              <Field>People
                <select value={opts.people} onChange={(e) => { setOpts({ ...opts, people: e.target.value }); setPrice(null); }}>
                  <option value="one">one</option><option value="2">2 (bout)</option><option value="all">all</option>
                </select>
              </Field>
              <Field><span><input type="checkbox" checked={opts.sword} onChange={(e) => { setOpts({ ...opts, sword: e.target.checked }); setPrice(null); }} /> Track sword (fencing)</span></Field>
              <Field><span><input type="checkbox" checked={opts.static_cam} onChange={(e) => setOpts({ ...opts, static_cam: e.target.checked })} /> Static camera</span></Field>
            </>
          )}
        </Row>
      )}

      {model === "local" && (
        <Row style={{ marginTop: 14 }}>
          <Button $primary onClick={() => start(false)} disabled={!!job}>Run fast local model (free)</Button>
          <Muted>The first run may install MediaPipe (about 280 MB, needs internet once).</Muted>
        </Row>
      )}

      {model === "online" && (
        <div style={{ marginTop: 14 }}>
          <Row>
            <Button onClick={checkPrice} disabled={priceLoading || !!job}>{priceLoading ? "Checking price…" : "Check token price"}</Button>
            {price && (
              <span>
                Price: <strong>{tokens != null ? `${tokens} tokens` : JSON.stringify(price.price)}</strong> for {price.seconds}s at {price.fps} fps, people: {price.people}{price.sword ? ", sword" : ""}.
              </span>
            )}
          </Row>
          {price && (
            <Row style={{ marginTop: 10 }}>
              <Button $primary onClick={() => start(true)} disabled={!!job}>
                Confirm and run online model{tokens != null ? ` (${tokens} tokens)` : ""}
              </Button>
              <Muted>Nothing is charged until you press confirm.</Muted>
            </Row>
          )}
        </div>
      )}
      {job && <Muted>Running the {model === "local" ? "local" : "online"} model… this can take a while.</Muted>}
    </Card>
  );
}

// ---------------- results ----------------
function CoachTab({ person }) {
  const c = person.coach;
  return (
    <>
      <Grid>
        <Stat><div className="label">Technique score</div><div className="value">{c.score}/100</div><div className="sub">front leg: {c.front_leg}</div></Stat>
        {c.flags.map((f) => (
          <FlagCardMini key={f.id} f={f} />
        ))}
      </Grid>
      <Card style={{ marginTop: 16 }}>
        <h2>Lunges</h2>
        {c.lunges.length === 0 ? <Muted>No lunges detected.</Muted> : (
          <Table>
            <thead><tr><th>#</th><th>Start</th><th>Bottom</th><th>End</th><th>Depth (x leg)</th><th>Front knee min</th><th>Recovery</th><th>Notes</th></tr></thead>
            <tbody>
              {c.lunges.map((l, i) => (
                <tr key={i}><td>{i + 1}</td><td>{fmt(l.start_t)}s</td><td>{fmt(l.bottom_t)}s</td><td>{fmt(l.end_t)}s</td>
                  <td>{fmt(l.depth_ratio)}</td><td>{fmt(l.front_knee_min_deg, 0)}°</td><td>{l.recovery_s == null ? "–" : `${fmt(l.recovery_s)}s`}</td>
                  <td>{(l.notes || []).join(", ")}</td></tr>
              ))}
            </tbody>
          </Table>
        )}
        <h3>Charts</h3>
        <Grid $min={320}>
          <TimeChart title="Knee angles" yLabel="deg" lines={[
            { data: c.charts.front_knee_deg, name: "front knee" }, { data: c.charts.back_knee_deg, name: "back knee" }]}
            markers={c.lunges.map((l) => ({ t: l.bottom_t, severity: "watch" }))} />
          <TimeChart title="Stance width" yLabel="x leg length" lines={[{ data: c.charts.stance_width_ratio, name: "stance" }]} />
          <TimeChart title="Hip height above feet" yLabel="m" lines={[{ data: c.charts.hip_height_above_feet, name: "hips" }]} />
          <TimeChart title="Trunk lean" yLabel="deg from vertical" lines={[{ data: c.charts.trunk_lean_deg, name: "lean" }]} />
        </Grid>
      </Card>
    </>
  );
}

function FlagCardMini({ f }) {
  return (
    <div style={{ background: theme.panel2, borderLeft: `4px solid ${theme[f.status] || theme.info}`, borderRadius: 10, padding: "12px 14px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, fontWeight: 600, marginBottom: 6 }}>
        <span>{f.title}</span><Badge $status={f.status}>{STATUS_LABEL[f.status]}</Badge>
      </div>
      <p style={{ margin: 0, color: theme.muted, fontSize: 14, lineHeight: 1.45 }}>{f.message}</p>
    </div>
  );
}

function InjuryTab({ person }) {
  const inj = person.injury;
  return (
    <>
      <Grid>
        <Stat><div className="label">Risk level</div><div className="value"><Badge $status={inj.risk_level === "none" ? "good" : inj.risk_level}>{inj.risk_level}</Badge></div><div className="sub">score {inj.risk_score}/100</div></Stat>
        <Stat><div className="label">High</div><div className="value">{inj.counts.high}</div></Stat>
        <Stat><div className="label">Medium</div><div className="value">{inj.counts.medium}</div></Stat>
        <Stat><div className="label">Low</div><div className="value">{inj.counts.low}</div></Stat>
        <Stat><div className="label">Typical L/R knee difference</div><div className="value">{fmt(inj.summary.asymmetry_typical_deg, 0)}°</div></Stat>
      </Grid>
      <Card style={{ marginTop: 16 }}>
        <h2>Alerts</h2>
        {inj.alerts.length === 0 ? <Muted>No injury-risk alerts in this clip.</Muted> : (
          <Table>
            <thead><tr><th>Time</th><th>Type</th><th>Side</th><th>Severity</th><th>Peak</th><th>What to do</th></tr></thead>
            <tbody>
              {inj.alerts.map((a, i) => (
                <tr key={i}>
                  <td>{fmt(a.start_t)}–{fmt(a.end_t)}s</td>
                  <td>{a.type.replace(/_/g, " ")}</td>
                  <td>{a.side || "–"}</td>
                  <td><Badge $status={a.severity}>{a.severity}</Badge></td>
                  <td>{fmt(a.peak_value)} {a.unit}</td>
                  <td style={{ color: theme.muted }}>{a.advice}{a.note ? ` (${a.note})` : ""}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        <h3>Charts (alert times marked)</h3>
        <Grid $min={320}>
          <TimeChart title="Knee inward offset (valgus)" yLabel="m" lines={[
            { data: inj.charts.left_knee_inward_m, name: "left" }, { data: inj.charts.right_knee_inward_m, name: "right" }]}
            markers={inj.alerts.filter((a) => a.type === "knee_valgus").map((a) => ({ t: a.peak_t, severity: a.severity }))} />
          <TimeChart title="Front knee past toes" yLabel="m" lines={Object.keys(inj.charts).filter((k) => k.includes("past_toe")).map((k) => ({ data: inj.charts[k], name: k.split("_")[0] }))} />
          <TimeChart title="Left/right knee difference" yLabel="deg" lines={[{ data: inj.charts.knee_asymmetry_deg, name: "difference" }]} />
          <TimeChart title="Hip downward speed" yLabel="m/s" lines={[{ data: inj.charts.hip_down_speed_mps, name: "down speed" }]}
            markers={inj.alerts.filter((a) => a.type === "landing_impact").map((a) => ({ t: a.peak_t, severity: a.severity }))} />
        </Grid>
        <Muted>Thresholds (low / medium / high): knee valgus {inj.thresholds.knee_valgus_m.join(" / ")} m · knee past toe {inj.thresholds.knee_past_toe_m.join(" / ")} m · asymmetry {inj.thresholds.asymmetry_deg.join(" / ")}° · landing {inj.thresholds.landing_down_speed_mps.join(" / ")} m/s.</Muted>
      </Card>
    </>
  );
}

function BoutTab({ bout }) {
  if (!bout.available) return <Card><h2>Bout analysis</h2><Muted>{bout.message}</Muted></Card>;
  const d = bout.distance;
  return (
    <>
      <Grid>
        <Stat><div className="label">Closest distance</div><div className="value">{fmt(d.min_m)} m</div><div className="sub">at {fmt(d.closest_t)}s</div></Stat>
        <Stat><div className="label">Average distance</div><div className="value">{fmt(d.mean_m)} m</div></Stat>
        <Stat><div className="label">Farthest distance</div><div className="value">{fmt(d.max_m)} m</div></Stat>
        <Stat><div className="label">Closing / opening phases</div><div className="value">{d.closing_phases} / {d.opening_phases}</div></Stat>
      </Grid>
      <Card style={{ marginTop: 16 }}>
        <h2>Distance between fencers</h2>
        <TimeChart title="Distance" yLabel="m" lines={[{ data: d.series, name: "distance" }]} height={240} />
      </Card>
      <Grid $min={380}>
        {bout.people.map((p) => (
          <Card key={p.person}>
            <h2>Person {p.person} footwork</h2>
            <Grid $min={110}>
              <Stat><div className="label">Advances</div><div className="value">{p.footwork.counts.advance}</div></Stat>
              <Stat><div className="label">Retreats</div><div className="value">{p.footwork.counts.retreat}</div></Stat>
              <Stat><div className="label">Lunges</div><div className="value">{p.footwork.counts.lunge}</div></Stat>
              <Stat><div className="label">Top speed</div><div className="value">{fmt(p.footwork.max_speed_mps)} m/s</div><div className="sub">avg {fmt(p.footwork.mean_speed_mps)} m/s</div></Stat>
            </Grid>
            <div style={{ marginTop: 10 }}>
              <TimeChart title="Speed / toward opponent" yLabel="m/s" lines={[
                { data: p.charts.speed_mps, name: "speed" }, { data: p.charts.toward_opponent_mps, name: "toward opponent" }]} />
            </div>
            {p.steps.length > 0 && (
              <Table style={{ marginTop: 8 }}>
                <thead><tr><th>Action</th><th>Start</th><th>End</th><th>Peak speed</th></tr></thead>
                <tbody>{p.steps.map((s, i) => <tr key={i}><td>{s.type}</td><td>{fmt(s.start_t)}s</td><td>{fmt(s.end_t)}s</td><td>{fmt(s.peak_speed_mps)} m/s</td></tr>)}</tbody>
              </Table>
            )}
            <h3>Sword</h3>
            {p.sword ? (
              <>
                <Muted>{p.sword.action_count} blade action(s), top tip speed {fmt(p.sword.max_tip_speed_mps)} m/s.</Muted>
                {p.charts.sword_tip_speed_mps && <TimeChart title="Sword tip speed" yLabel="m/s" lines={[{ data: p.charts.sword_tip_speed_mps, name: "tip speed" }]} />}
                {p.sword.actions.length > 0 && (
                  <Table><thead><tr><th>Time</th><th>Kind</th><th>Peak tip speed</th></tr></thead>
                    <tbody>{p.sword.actions.map((a, i) => <tr key={i}><td>{fmt(a.peak_t)}s</td><td>{a.kind}</td><td>{fmt(a.peak_tip_speed_mps)} m/s</td></tr>)}</tbody></Table>
                )}
              </>
            ) : <Muted>No sword data for this person.</Muted>}
          </Card>
        ))}
      </Grid>
      {bout.notes.map((n, i) => <Muted key={i}>{n}</Muted>)}
    </>
  );
}

const METRIC_LABELS = {
  stance_width_ratio: "Stance width (x leg)", knee_past_toe_m: "Front knee past toes (m)", trunk_lean_deg: "Trunk lean (deg)",
  lunge_count: "Lunges", lunge_depth_ratio: "Lunge depth (x leg)", recovery_s: "Recovery (s)", injury_alerts: "Injury alerts",
  injury_high: "High-severity alerts", injury_risk_score: "Injury risk score", asymmetry_deg: "L/R knee difference (deg)",
  max_down_speed_mps: "Max hip down speed (m/s)", bout_min_distance_m: "Closest bout distance (m)",
  bout_mean_distance_m: "Mean bout distance (m)", p1_lunges: "Person 1 lunges", p2_lunges: "Person 2 lunges",
};

function DashboardTab({ analysisId, report }) {
  const [athletes, setAthletes] = useState([]);
  const [selected, setSelected] = useState(null);
  const [data, setData] = useState(null);
  const [name, setName] = useState("");
  const [title, setTitle] = useState("");
  const [msg, setMsg] = useState(null);
  const [metric, setMetric] = useState("stance_width_ratio");

  const refresh = async (sel = selected) => {
    const list = await api("/api/athletes");
    setAthletes(list);
    const pick = sel ?? (list[0] && list[0].id);
    if (pick) { setSelected(pick); setData(await api(`/api/athletes/${pick}/sessions`)); }
  };
  useEffect(() => { refresh().catch((e) => setMsg(e.message)); }, []);

  const save = async () => {
    setMsg(null);
    try {
      await api("/api/sessions", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ analysis_id: analysisId, athlete: name, title: title || null }) });
      setMsg(`Saved session for ${name}.`);
      const list = await api("/api/athletes");
      const a = list.find((x) => x.name.toLowerCase() === name.trim().toLowerCase());
      await refresh(a ? a.id : null);
    } catch (e) { setMsg(e.message); }
  };

  const remove = async (id) => {
    await api(`/api/sessions/${id}`, { method: "DELETE" });
    await refresh();
  };

  const trendKeys = data ? Object.keys(data.trends) : [];
  return (
    <>
      {analysisId && report && (
        <Card>
          <h2>Save this session</h2>
          <Row $align="flex-end">
            <Field>Athlete<Input list="athletes" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Swayam" /></Field>
            <datalist id="athletes">{athletes.map((a) => <option key={a.id} value={a.name} />)}</datalist>
            <Field>Session title<Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={report.source_name} /></Field>
            <Button $primary onClick={save} disabled={!name.trim()}>Save to dashboard</Button>
            {msg && <Muted>{msg}</Muted>}
          </Row>
        </Card>
      )}
      <Card>
        <h2>Athlete progress</h2>
        {athletes.length === 0 ? <Muted>No saved sessions yet. Analyze a clip and save it above.</Muted> : (
          <>
            <Row>
              <Field>Athlete
                <select value={selected || ""} onChange={async (e) => { const id = Number(e.target.value); setSelected(id); setData(await api(`/api/athletes/${id}/sessions`)); }}>
                  {athletes.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.sessions})</option>)}
                </select>
              </Field>
              <Field>Metric
                <select value={metric} onChange={(e) => setMetric(e.target.value)}>
                  {trendKeys.map((k) => <option key={k} value={k}>{METRIC_LABELS[k] || k}</option>)}
                </select>
              </Field>
            </Row>
            {data && (
              <>
                <div style={{ marginTop: 12 }}>
                  <TrendChart title={METRIC_LABELS[metric] || metric} points={data.trends[metric] || data.trends[trendKeys[0]]} height={240} />
                </div>
                <Grid $min={260} style={{ marginTop: 12 }}>
                  {["lunge_depth_ratio", "injury_risk_score", "recovery_s"].filter((k) => data.trends[k]).map((k) => (
                    <TrendChart key={k} title={METRIC_LABELS[k] || k} points={data.trends[k]} height={160} />
                  ))}
                </Grid>
                <h3>Sessions</h3>
                <Table>
                  <thead><tr><th>Date</th><th>Title</th><th>Model</th><th>Stance</th><th>Lunges</th><th>Risk</th><th></th></tr></thead>
                  <tbody>
                    {data.sessions.map((s) => (
                      <tr key={s.id}>
                        <td>{new Date(s.created_at * 1000).toLocaleString()}</td><td>{s.title}</td><td>{s.model}</td>
                        <td>{fmt(s.metrics.stance_width_ratio)}</td><td>{s.metrics.lunge_count ?? "–"}</td><td>{s.metrics.injury_risk_score ?? "–"}</td>
                        <td><Button onClick={() => remove(s.id)}>Delete</Button></td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </>
            )}
          </>
        )}
      </Card>
    </>
  );
}

// ---------------- app ----------------
export default function App() {
  const [video, setVideo] = useState(null);
  const [analysisId, setAnalysisId] = useState(null);
  const [report, setReport] = useState(null);
  const [tab, setTab] = useState("coach");
  const [personIdx, setPersonIdx] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [health, setHealth] = useState(null);

  useEffect(() => { api("/api/health").then(setHealth).catch(() => setHealth({ ok: false })); }, []);

  // Deep link: /?demo=example loads the bundled example; &tab=injury|bout|dashboard|skeleton picks a tab.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.get("demo") === "example" || q.get("demo") === "bout") {
      const load = q.get("demo") === "bout"
        ? fetch("/examples/synthetic_bout_two_people.pose.json").then((r) => r.blob()).then((b) => { const fd = new FormData(); fd.append("file", b, "synthetic_bout_two_people.pose.json"); return api("/api/upload", { method: "POST", body: fd }); })
        : api("/api/example");
      load.then((res) => { showReport(res.analysis_id, res.report); if (q.get("tab")) setTab(q.get("tab")); }).catch(() => {});
    } else if (q.get("tab")) setTab(q.get("tab"));
  }, []);

  const showReport = (id, rep) => { setAnalysisId(id); setReport(rep); setVideo(null); setTab("coach"); setPersonIdx(0); };
  const person = report && report.people[Math.min(personIdx, report.people.length - 1)];

  return (
    <ThemeProvider theme={theme}>
      <GlobalStyle />
      <Page>
        <Header>
          <h1>FencingAI Monitor</h1>
          <span>Technique coach · Injury-risk alerts · Progress dashboard · Bout analysis</span>
        </Header>
        {health && !health.skill_found && (
          <ErrorBox>Skill folder not found at {health.skill_dir}. Pose .json files still work, but running models needs the fencingai-pose3d skill (or set SKILL_DIR).</ErrorBox>
        )}
        <UploadPanel busy={busy} setBusy={setBusy} setError={setError}
          onPose={showReport} onVideo={(v) => { setVideo(v); setReport(null); setAnalysisId(null); }} />
        {video && <ModelPanel video={video} onDone={showReport} setError={setError} />}
        {error && <ErrorBox>{error}</ErrorBox>}

        {report && (
          <>
            <Card>
              <Row>
                <strong>{report.source_name}</strong>
                <Badge $status="info">{report.model_name || report.model}</Badge>
                <span style={{ color: theme.muted, fontSize: 13 }}>
                  {report.video.frame_count} frames · {fmt(report.video.fps, 0)} fps · {fmt(report.video.duration_s, 1)} s · {report.people_count} person(s)
                </span>
                {report.people_count > 1 && (
                  <select value={personIdx} onChange={(e) => setPersonIdx(Number(e.target.value))}>
                    {report.people.map((p, i) => <option key={i} value={i}>Person {p.person}</option>)}
                  </select>
                )}
              </Row>
              {report.local_model_note && <Muted>{report.local_model_note}</Muted>}
            </Card>
            <Tabs>
              {[["coach", "Technique coach"], ["injury", "Injury-risk alerts"], ["bout", "Bout analysis"], ["dashboard", "Progress dashboard"], ["skeleton", "Skeleton"]].map(([k, label]) => (
                <Tab key={k} $active={tab === k} onClick={() => setTab(k)}>{label}</Tab>
              ))}
            </Tabs>
            {tab === "coach" && person && <CoachTab person={person} />}
            {tab === "injury" && person && <InjuryTab person={person} />}
            {tab === "bout" && <BoutTab bout={report.bout} />}
            {tab === "skeleton" && (
              <SkeletonViewer analysisId={analysisId} frameCount={person ? person.frames : 0} peopleCount={report.people_count} />
            )}
          </>
        )}
        {tab === "dashboard" && <DashboardTab analysisId={analysisId} report={report} />}
        {!report && tab !== "dashboard" && (
          <Row><Button onClick={() => setTab("dashboard")}>Open progress dashboard</Button></Row>
        )}
      </Page>
    </ThemeProvider>
  );
}
