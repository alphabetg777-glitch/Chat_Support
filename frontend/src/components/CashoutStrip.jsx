import { useEffect, useState } from "react";
import { api } from "../api";
import Icon from "./Icon";
import PhotoViewer from "./PhotoViewer";

// /?preview=cashouts shows the design with sample data, and says so.
const PREVIEW = new URLSearchParams(location.search).get("preview") === "cashouts";
const ENOUGH_TO_GLIDE = 6; // fewer would leave gaps, so they stand still
const SECONDS_PER_CARD = 5;

const money = (amount) => Number(amount).toLocaleString("en-US", { style: "currency", currency: "USD" });
// The date alone, whatever the reader's time zone.
const day = (iso) => new Date(`${iso}T00:00`).toLocaleDateString(undefined, { dateStyle: "medium" });

function Statement({ cashout: c, copy, onPhoto }) {
  const rows = [["Paid to", c.name], ["Date", day(c.paid_on)], ["Game", c.game], ["Paid by", c.method]].filter(([, value]) => value);
  return (
    <li className="statement" aria-hidden={copy || undefined}>
      <div className="statement-head"><span>Cashout statement</span><Icon name="check" size={16} /></div>
      {c.photo && (
        <button className="statement-photo" onClick={() => onPhoto(c)} tabIndex={copy ? -1 : undefined} aria-label={`Open the payment photo for ${c.name}`}>
          <img src={c.photo} alt="" loading="lazy" />
        </button>
      )}
      <strong className="statement-amount">{money(c.amount)}</strong>
      <dl>{rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      <div className="statement-foot">Cashout completed</div>
    </li>
  );
}

// Real cashouts from the Django admin. Nothing is shown until there are some.
export default function CashoutStrip({ still }) {
  const [cashouts, setCashouts] = useState([]);
  const [photo, setPhoto] = useState(null);

  useEffect(() => {
    const load = PREVIEW ? import("../sampleCashouts").then((m) => m.default) : api("cashouts/");
    load.then(setCashouts).catch(() => {}); // the page works without them
  }, []);

  if (!cashouts.length) return null;
  const glide = !still && cashouts.length >= ENOUGH_TO_GLIDE;
  return (
    <section className="cashouts" aria-labelledby="cashouts">
      {PREVIEW && <p className="preview-note" role="note">Design preview with sample data. Visitors don't see these cashouts.</p>}
      <h2 id="cashouts">Our Cashouts &amp; Winnings</h2>
      <div className={glide ? "cashout-window glide" : "cashout-window"}>
        <ul className="cashout-track" style={{ animationDuration: `${cashouts.length * SECONDS_PER_CARD}s` }}>
          {cashouts.map((c) => <Statement key={c.id} cashout={c} onPhoto={setPhoto} />)}
          {/* The second copy makes the loop seamless */}
          {glide && cashouts.map((c) => <Statement key={`copy-${c.id}`} cashout={c} copy onPhoto={setPhoto} />)}
        </ul>
      </div>
      {photo && <PhotoViewer message={{ image: photo.photo, pending: true }} onClose={() => setPhoto(null)} />}
    </section>
  );
}
