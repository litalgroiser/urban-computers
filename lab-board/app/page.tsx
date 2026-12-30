import { readBoard, type Build, type Component } from '../lib/db';
import { ActionButton, AutoRefresh } from './controls';
import { Computer } from './computer';

export const dynamic = 'force-dynamic';

const STEP: Record<string, string> = { order_parts: 'הזמנת רכיבים', assemble: 'הרכבה', install: 'התקנה', test: 'בדיקה', ship: 'משלוח' };
const PART = { needed: 'צריך להזמין', ordered: 'הוזמן', arrived: 'הגיע' };
const date = (d: Date) => d.toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric', timeZone: 'Asia/Jerusalem' });

function since(d: Date | null) {
  if (!d) return '';
  const minutes = Math.max(0, Math.floor((Date.now() - d.getTime()) / 60_000));
  if (minutes < 1) return 'עכשיו';
  if (minutes < 60) return minutes === 1 ? 'דקה' : `${minutes} דקות`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? (hours === 1 ? 'שעה' : `${hours} שעות`) : `${Math.floor(hours / 24)} ימים`;
}

const isClosed = (b: Build) => b.order_status === 'refunded' || b.order_status === 'cancelled';
const isStopped = (b: Build) => Boolean(b.hold_reason) || isClosed(b);

function Card({ b, components }: { b: Build; components: Map<string, Component> }) {
  const stopped = isStopped(b);
  const waitingParts = b.parts.filter((p) => p.status === 'ordered');
  return (
    <article className={stopped ? 'stopped' : b.overdue ? 'overdue' : undefined} data-order={b.woo_order_id}>
      <Computer build={b} components={components} />
      <header>
        <p className="order">הזמנה <bdi>{b.order_number}</bdi>{Number(b.computers) > 1 && `, מחשב ${b.seq} מתוך ${b.computers}`} · {date(b.ordered_at)}</p>
        <h3>{b.base_name}</h3>
        <p>{b.customer ?? 'לקוח לא ידוע'}</p>
      </header>
      {stopped && <p className="badge">מוקפא</p>}
      {!stopped && b.overdue && <p className="badge">תקוע: {since(b.started_at)} בשלב, והזמן המותר הוא {b.max_hours} שעות</p>}
      <p className="waiting"><strong>מחכה ל:</strong> {b.waiting_for}{!stopped && b.started_at && !b.overdue && <span> · {since(b.started_at)}</span>}</p>
      <ol className="steps">
        {b.steps.map((s) => <li key={s.step} className={s.done ? 'done' : s.step === b.step ? 'now' : undefined} aria-current={s.step === b.step ? 'step' : undefined}>{STEP[s.step]}</li>)}
      </ol>
      <ul className="parts">
        {b.parts.map((p) => (
          <li key={p.id} data-status={p.status}>
            <span>{p.name}{p.qty > 1 && ` × ${p.qty}`}</span><small>{PART[p.status]}</small>
            {p.status === 'ordered' && !isClosed(b) && waitingParts.length > 1 && <ActionButton action="arrived" id={b.build_id} part={p.id} label="הגיע" quiet />}
          </li>
        ))}
      </ul>
      {b.extras && <p className="extras">כולל: {b.extras}</p>}
      <footer>
        {!isClosed(b) && waitingParts.length > 0 && <ActionButton action="arrived" id={b.build_id} label={waitingParts.length > 1 ? 'כל הרכיבים הגיעו' : 'הרכיב הגיע'} quiet />}
        {/* The key clears an old "parts are missing" refusal as soon as a part arrives */}
        {!stopped && b.step_id && b.step && <ActionButton key={b.parts.map((p) => p.status).join()} action="finish" id={b.step_id} label={`סיום שלב: ${STEP[b.step]}`} />}
        {isClosed(b) && <ActionButton action="close" id={b.build_id} label={b.status === 'return_pending' ? 'המחשב חזר, להוריד מהלוח' : 'העבודה נעצרה, להוריד מהלוח'} />}
      </footer>
    </article>
  );
}

export default async function Page() {
  const { builds, held, components } = await readBoard();
  const attention = builds.filter((b) => isStopped(b) || b.overdue);
  const rest = builds.filter((b) => !isStopped(b) && !b.overdue);
  const active = builds.filter((b) => !isStopped(b));
  const toOrder = active.flatMap((b) => b.parts).filter((p) => p.status === 'needed').reduce((n, p) => n + p.qty, 0);
  return (
    <main>
      <AutoRefresh />
      <div className="top">
        <div>
          <h1>לוח המעבדה</h1>
          <p className="live">מתעדכן לבד כל 20 שניות</p>
        </div>
        <ul className="tiles">
          <li><b>{builds.length}</b><span>{builds.length === 1 ? 'מחשב בלוח' : 'מחשבים בלוח'}</span></li>
          <li className={attention.length ? 'late' : undefined}><b>{attention.length}</b><span>תקועים או מוקפאים</span></li>
          <li className={held.length ? 'held-count' : undefined}><b>{held.length}</b><span>הזמנות שנעצרו לפני המעבדה</span></li>
          <li><b>{toOrder}</b><span>פריטים שצריך להזמין</span></li>
        </ul>
      </div>
      <ol className="line" aria-label="כמה מחשבים בכל שלב">
        {Object.entries(STEP).map(([step, name]) => { const n = active.filter((b) => b.step === step).length; return <li key={step} className={n ? 'busy' : undefined}><b>{n}</b><span>{name}</span></li>; })}
      </ol>

      <section aria-labelledby="attention">
        <h2 id="attention">תקוע, ולמה</h2>
        <p className="note">מחשב נחשב תקוע כשעבר הזמן המותר לשלב. הזמנים הם הנחה שלנו, ואפשר לשנות אותם בטבלת ההגדרות.</p>
        {attention.length + held.length === 0 && <p className="empty">שום דבר לא תקוע כרגע.</p>}
        {held.map((o) => (
          <article key={o.woo_order_id} className="held" data-order={o.woo_order_id}>
            <h3>הזמנה <bdi>{o.order_number}</bdi> עוד לא הגיעה למעבדה</h3>
            <p>{o.customer ?? 'לקוח לא ידוע'} · {date(o.ordered_at)}</p>
            <p className="waiting"><strong>מחכה ל:</strong> תיקון של נציג. {o.issues}</p>
          </article>
        ))}
        <div className="grid">{attention.map((b) => <Card key={b.build_id} b={b} components={components} />)}</div>
      </section>

      <section aria-labelledby="rest">
        <h2 id="rest">בעבודה, מההזמנה הישנה לחדשה</h2>
        <p className="note">בתמונה, רכיב שעוד לא הגיע נראה עמום. הוא נדלק כשמסמנים שהגיע.</p>
        {rest.length === 0 && <p className="empty">אין מחשבים בעבודה. הזמנה ששולמה תופיע כאן לבד.</p>}
        <div className="grid">{rest.map((b) => <Card key={b.build_id} b={b} components={components} />)}</div>
      </section>
    </main>
  );
}
