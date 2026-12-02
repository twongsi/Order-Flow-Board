import { useEffect, useMemo, useState } from 'react';
import type { ThaiAsset, ThaiSnapshot } from '../integrations/thai';
import { exportGiiWeeklyCsv } from '../integrations/thai';
import { applyTheme } from './palette';
import { BRAND } from '../config';
import './thai.css';

const num = (v: number, digits = 2) => new Intl.NumberFormat('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(v);
const change = (v: number | null) => v === null ? '—' : `${v > 0 ? '+' : ''}${num(v)}%`;
const day = (v: string | null) => v ? new Date(`${v.slice(0, 10)}T12:00:00+07:00`).toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: 'numeric' }) : 'ไม่มีข้อมูล';
const stamp = (v: string | null) => v ? new Date(v).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', dateStyle: 'medium', timeStyle: 'short' }) : 'ไม่ได้ระบุ';

function download(name: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a'); a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Sparkline({ asset, large = false }: { asset: ThaiAsset; large?: boolean }) {
  const prices = asset.bars.slice(large ? -53 : -20).map(b => b.adjustedClose);
  const min = Math.min(...prices), max = Math.max(...prices), span = max - min || 1;
  const width = large ? 760 : 160, height = large ? 220 : 42;
  const points = prices.map((v, i) => `${8 + i * (width - 16) / Math.max(1, prices.length - 1)},${height - 8 - (v - min) / span * (height - 16)}`).join(' ');
  const positive = prices.at(-1)! >= prices[0];
  return <svg className={`th-spark ${positive ? 'positive' : 'negative'}`} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${asset.symbol}: adjusted close across ${prices.length} weekly observations`}><path d={`M8 ${height - 8}H${width - 8}`} className="spark-grid" /><polyline points={points} fill="none" stroke="currentColor" strokeWidth={large ? 3 : 2} vectorEffect="non-scaling-stroke" /></svg>;
}

export function ThaiBoard() {
  const [snapshot, setSnapshot] = useState<ThaiSnapshot | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [market, setMarket] = useState('all');
  const [sector, setSector] = useState('all');
  const [sort, setSort] = useState('symbol');
  const [selected, setSelected] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => { applyTheme('dark'); }, []);
  async function load(refresh = false, signal?: AbortSignal) {
    setBusy(true); setError(null);
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}api/thai${refresh ? '?refresh=1' : ''}`, { signal: signal ?? AbortSignal.timeout(90_000), cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `Source HTTP ${res.status}`);
      if (data.schemaVersion !== 'gii-thai-board/v1' || !Array.isArray(data.assets)) throw new Error('Unexpected Thai data schema');
      setSnapshot(data);
      if (refresh) setNotice('ตรวจแหล่งข้อมูลฉบับที่ระบุแล้ว · เวลาดึงข้อมูลแยกจากเวลาที่สังเกตราคา');
    } catch (e) { if (!signal?.aborted) setError(e instanceof Error ? e.message : 'โหลดข้อมูลไม่ได้'); }
    finally { if (!signal?.aborted) setBusy(false); }
  }
  useEffect(() => { const controller = new AbortController(); void load(false, controller.signal); return () => controller.abort(); }, []);
  useEffect(() => { if (!notice) return; const id = setTimeout(() => setNotice(null), 6000); return () => clearTimeout(id); }, [notice]);
  useEffect(() => {
    if (!selected) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setSelected(null); };
    addEventListener('keydown', onKey); return () => removeEventListener('keydown', onKey);
  }, [selected]);

  const assets = snapshot?.assets ?? [];
  const sectors = [...new Set(assets.map(a => a.sector))].sort();
  const visible = useMemo(() => assets.filter(a => (!query || `${a.symbol} ${a.sector}`.toLowerCase().includes(query.toLowerCase())) && (market === 'all' || a.market === market) && (sector === 'all' || a.sector === sector)).sort((a, b) => sort === 'change' ? (b.changePct ?? -Infinity) - (a.changePct ?? -Infinity) : a.symbol.localeCompare(b.symbol)), [snapshot, query, market, sector, sort]);
  const up = assets.filter(a => (a.changePct ?? 0) > 0).length, down = assets.filter(a => (a.changePct ?? 0) < 0).length, flat = assets.length - up - down;
  const chosen = assets.find(a => a.symbol === selected);
  const frequencies = snapshot?.frequency === '1d' ? 'รายวัน' : snapshot?.frequency === 'mixed' ? 'หลายความถี่' : 'รายสัปดาห์';

  const copyBrief = async () => {
    if (!snapshot) return;
    const text = [`GII — Thai research snapshot (${snapshot.frequency}, ${snapshot.dateSemantics})`, `Latest period label: ${snapshot.latestDate}. Observed price timestamp: not verified. Source retrieval: ${snapshot.sourceRetrievedAt}.`, `Coverage: ${snapshot.coverage.loaded}/${snapshot.coverage.requested} selected names, not market-wide.`, 'Research only. No institutional-flow inference or production trading signal.', ...visible.map(a => `${a.symbol} (${a.market}): ${a.price} THB, adjusted-close change ${change(a.changePct)}, period ${a.latestDate}, ${a.latestPeriodComplete ? 'completed period' : 'provisional period'}.`)].join('\n');
    try { await navigator.clipboard.writeText(text); setNotice('คัดลอกสรุปพร้อมที่มาและข้อจำกัดแล้ว'); }
    catch { download('gii-thai-brief.txt', text, 'text/plain;charset=utf-8'); }
  };

  return <div className="thai-app">
    <header className="th-header">
      <a className="th-brand" href="?m=th"><span className="th-monogram">G</span><span><b>GII <i>/</i> MARKET FLOW</b><small>Research workspace</small></span></a>
      <nav aria-label="Markets"><a href="?m=us">US Stocks</a><a href="?m=crypto">Crypto</a><a className="active" href="?m=th" aria-current="page">SET / mai</a></nav>
      <a className="th-source-link" href={BRAND.repoUrl} target="_blank" rel="noreferrer">Source & methods</a>
    </header>

    <main className="th-main">
      <section className="th-hero">
        <div><p className="th-eyebrow">THAILAND · SELECTED WATCHLIST</p><h1>มองตลาดไทย<br /><span>พร้อมที่มาของทุกตัวเลข</span></h1><p className="th-intro">ราคา ปริมาณซื้อขาย และแนวโน้มของหุ้นที่ติดตาม<br className="desktop-break" /> เตรียมข้อมูลวิจัยสำหรับ GII ในหน้าจอเดียว</p></div>
        <div className="th-hero-side"><span className="th-badge">RESEARCH SNAPSHOT</span><p>ข้อมูล{frequencies}</p><strong>{day(snapshot?.latestDate ?? null)}</strong><small>{snapshot?.dateSemantics === 'WEEK_START' ? 'วันที่เริ่มสัปดาห์ · สัปดาห์ปัจจุบันอาจยังไม่ครบ' : 'ป้ายวันที่ตามแหล่งข้อมูล'}</small><button className="th-button" disabled={busy} onClick={() => void load(true)}>{busy ? 'กำลังตรวจข้อมูล…' : 'ตรวจแหล่งข้อมูลอีกครั้ง'}</button></div>
      </section>

      <div className="th-evidence-strip"><span className="th-badge subtle">ที่มาชัดเจน</span><span>Yahoo Finance ผ่านคลัง thai-stock-quote</span><span className="th-divider" /><span>ยังไม่มีเวลาสังเกตราคาที่ตรวจยืนยันได้</span><span className="th-divider" /><span>ใช้เพื่อวิจัย</span></div>
      {error && <div className="th-error" role="alert"><strong>ตรวจแหล่งข้อมูลไม่สำเร็จ</strong><span>{error}</span>{snapshot && <span>ยังแสดงข้อมูลฉบับที่ดึงสำเร็จล่าสุด</span>}</div>}
      {!snapshot && busy && <div className="th-empty"><div className="spinner" /><p>กำลังอ่านข้อมูลและตรวจที่มา…</p></div>}
      {!snapshot && !busy && <div className="th-empty"><p>ยังไม่มีข้อมูลที่แสดงได้</p><button className="th-button" onClick={() => void load()}>ลองอีกครั้ง</button></div>}

      {snapshot && <>
        <section className="th-metrics" aria-label="Watchlist overview">
          <div><span>หุ้นที่มีข้อมูล</span><strong>{assets.length}<em> / {snapshot.coverage.requested}</em></strong><small>SET {snapshot.coverage.markets.SET} · mai {snapshot.coverage.markets.mai}</small></div>
          <div><span>ราคาปรับขึ้น</span><strong className="positive">{up}<em> บริษัท</em></strong><small>เทียบแท่งก่อนหน้าที่มีข้อมูล</small></div>
          <div><span>ราคาปรับลง</span><strong className="negative">{down}<em> บริษัท</em></strong><small>คงที่หรือไม่มีค่าเปรียบเทียบ {flat}</small></div>
          <div><span>ความพร้อมสำหรับ GII</span><strong className="th-readiness">Research</strong><small>ยังไม่เปิดใช้เป็นสัญญาณซื้อขายจริง</small></div>
        </section>

        <section className="th-panel">
          <div className="th-section-heading"><div><p className="th-eyebrow">WATCHLIST EXPLORER</p><h2>สำรวจหุ้นที่ติดตาม</h2></div><div className="th-actions"><button onClick={copyBrief}>คัดลอกให้ AI</button><button onClick={() => download('gii-thai-evidence.json', JSON.stringify(snapshot, null, 2), 'application/json')}>ส่งออกหลักฐาน JSON</button></div></div>
          <div className="th-filters"><label className="th-search"><span>ค้นหาหุ้น</span><input placeholder="เช่น BCP, JMT, SUN" value={query} onChange={e => setQuery(e.target.value)} /></label><label><span>ตลาด</span><select value={market} onChange={e => setMarket(e.target.value)}><option value="all">SET และ mai</option> <option value="SET">SET</option><option value="mai">mai</option></select></label><label><span>กลุ่มอุตสาหกรรม</span><select value={sector} onChange={e => setSector(e.target.value)}><option value="all">ทุกกลุ่ม</option>{sectors.map(s => <option key={s}>{s}</option>)}</select></label><label><span>เรียงตาม</span><select value={sort} onChange={e => setSort(e.target.value)}><option value="symbol">ชื่อหุ้น</option><option value="change">การเปลี่ยนแปลงราคา</option></select></label></div>
          <div className="th-table-wrap"><table className="th-table"><thead><tr><th>หลักทรัพย์</th><th>ราคาล่าสุดในชุดข้อมูล</th><th>เปลี่ยนแปลง*</th><th>แนวโน้ม 20 แท่ง</th><th>ปริมาณเทียบค่าเฉลี่ย</th><th>ช่วงข้อมูล</th></tr></thead><tbody>{visible.map(a => <tr key={a.symbol}><td><button className="th-ticker" onClick={() => setSelected(a.symbol)}>{a.symbol}<span>{a.market} · {a.sector}</span></button></td><td className="th-numeric">{num(a.price)} <small>THB</small></td><td className={`th-numeric ${(a.changePct ?? 0) >= 0 ? 'positive' : 'negative'}`}>{change(a.changePct)}</td><td className="th-chart-cell"><Sparkline asset={a} /></td><td className="th-numeric">{a.volumeRatio === null ? <span className="th-muted" title="ไม่แสดงเมื่อสัปดาห์ยังไม่ครบหรือข้อมูลไม่พอ">ยังประเมินไม่ได้</span> : `${num(a.volumeRatio)}×`}</td><td><span className={`th-period ${a.latestPeriodComplete ? '' : 'provisional'}`}>{a.latestPeriodComplete ? 'ช่วงที่จบแล้ว' : 'ช่วงยังไม่ครบ'}</span><small className="th-bar-date">{a.latestDate}</small></td></tr>)}</tbody></table>{!visible.length && <div className="th-empty">ไม่พบหุ้นตามเงื่อนไข <button onClick={() => { setQuery(''); setMarket('all'); setSector('all'); }}>ล้างตัวกรอง</button></div>}</div>
          <p className="th-table-note">แสดง {visible.length} จาก {assets.length} หุ้นในรายการที่เลือก · *การเปลี่ยนแปลงใช้ adjusted close เทียบแท่งก่อนหน้าที่มีข้อมูล ส่วนราคาที่แสดงเป็น close ตามต้นทาง</p>
        </section>

        <section className="th-bottom-grid">
          <article className="th-panel th-info"><p className="th-eyebrow">DATA PROVENANCE</p><h2>อ่านข้อมูลให้ตรงความถี่</h2><dl><div><dt>ฉบับแหล่งข้อมูล</dt><dd><a href={`https://github.com/twongsi/thai-stock-quote/tree/${snapshot.sources[0]?.commit ?? 'main'}`} target="_blank" rel="noreferrer">{snapshot.sources[0]?.commit?.slice(0, 12) ?? 'ไม่มี commit'}</a></dd></div><div><dt>ดึงข้อมูลเมื่อ</dt><dd>{stamp(snapshot.sourceRetrievedAt)} น. (กรุงเทพฯ)</dd></div><div><dt>ความครอบคลุม</dt><dd>รายการที่เลือก · ไม่ใช่ทั้งตลาด</dd></div></dl><p>วันที่บนแท่งรายสัปดาห์คือวันเริ่มสัปดาห์ ไม่ใช่เวลาของราคาปิดรายวัน ปริมาณในสัปดาห์ที่ยังไม่ครบจะไม่ถูกนำไปให้คะแนนเทียบกับสัปดาห์เต็ม</p>{snapshot.coverage.failed.length > 0 && <details><summary>หุ้นที่ดึงข้อมูลไม่สำเร็จ ({snapshot.coverage.failed.length})</summary><ul>{snapshot.coverage.failed.map(f => <li key={f.symbol}>{f.symbol}: {f.reason}</li>)}</ul></details>}</article>
          <article className="th-panel th-info"><p className="th-eyebrow">GII CONNECTION</p><h2>นำข้อมูลไปศึกษาต่อ</h2><p>คลิกชื่อหุ้นเพื่อดูข้อมูลและดาวน์โหลด CSV ที่ตรงกับตัวนำเข้ารายสัปดาห์ของ GII หรือส่งออก JSON เพื่อเก็บตัวเลขพร้อมที่มาและสถานะการตรวจสอบ</p><div className="th-connection"><span>ข้อมูลต้นทาง</span><span>ตรวจรูปแบบ</span><span>ส่งออก GII</span></div><p className="th-muted">การเชื่อมครั้งนี้เปิดสำหรับงานวิจัย การใช้กับระบบสแกนรายวันยังต้องมีข้อมูลรายวันที่ตรวจยืนยันและผลทดสอบกลยุทธ์ที่รวมต้นทุน</p><a href={`${BRAND.repoUrl}/blob/feature/gii-market-integration/docs/THAI_GII_INTEGRATION.md`} target="_blank" rel="noreferrer">อ่านวิธีเชื่อมต่อและข้อจำกัด</a></article>
        </section>
      </>}
      <footer className="th-footer"><span>GII · Market Flow Board</span><span>ข้อมูลประกอบการวิจัย · ไม่มีการส่งคำสั่งซื้อขาย</span><a href={BRAND.repoUrl} target="_blank" rel="noreferrer">GitHub</a></footer>
    </main>

    {chosen && <div className="th-modal-backdrop" onClick={() => setSelected(null)}><section className="th-modal" role="dialog" aria-modal="true" aria-labelledby="th-detail-title" onClick={e => e.stopPropagation()}><button className="th-close" autoFocus onClick={() => setSelected(null)} aria-label="ปิดรายละเอียด">×</button><p className="th-eyebrow">{chosen.market} · {chosen.sector}</p><h2 id="th-detail-title">{chosen.symbol} <span>{num(chosen.price)} THB</span></h2><p className={(chosen.changePct ?? 0) >= 0 ? 'positive' : 'negative'}>{change(chosen.changePct)} เทียบแท่งก่อนหน้า · ป้ายสัปดาห์ {day(chosen.latestDate)}</p><Sparkline asset={chosen} large /><p className="th-muted">Adjusted close · {chosen.bars.length} แท่ง{chosen.frequency === '1wk' ? 'รายสัปดาห์' : 'รายวัน'}</p><h3>สิ่งที่ต้องทราบเกี่ยวกับข้อมูลนี้</h3><ul>{chosen.qualityNotes.map(note => <li key={note}>{note}</li>)}</ul><p><a href={chosen.source.url} target="_blank" rel="noreferrer">เปิดข้อมูลต้นทางฉบับที่ใช้</a></p><div className="th-actions"><button className="th-button" onClick={() => { try { download(`${chosen.symbol}-weekly-gii.csv`, exportGiiWeeklyCsv(chosen), 'text/csv;charset=utf-8'); setNotice(`ส่งออก ${chosen.symbol} สำหรับ GII แล้ว`); } catch (e) { setNotice(e instanceof Error ? e.message : 'Export unavailable'); } }}>ดาวน์โหลด CSV สำหรับ GII</button><button onClick={() => download(`${chosen.symbol}-evidence.json`, JSON.stringify(chosen, null, 2), 'application/json')}>ดาวน์โหลดข้อมูลพร้อมที่มา</button></div></section></div>}
    {notice && <div className="toast" role="status">{notice}</div>}
  </div>;
}
