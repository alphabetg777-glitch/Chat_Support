import { useEffect } from "react";

export default function PromoPopup({ onClaim, onClose }) {
  useEffect(() => {
    function onKey(e) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="promo" role="dialog" aria-modal="true" aria-labelledby="promo-title" onClick={(e) => e.stopPropagation()}>
        <button className="icon-btn promo-close" onClick={onClose} aria-label="Dismiss offer">×</button>
        <span className="promo-kicker">New customer offer</span>
        <h3 id="promo-title">Get $5 FREE play</h3>
        <p>Create an account today and claim your $5 freeplay bonus to use on your favorite games.</p>
        <button className="btn btn-primary promo-cta" onClick={onClaim}>Sign up — claim $5</button>
        <button className="btn btn-ghost promo-later" onClick={onClose}>Maybe later</button>
      </div>
    </div>
  );
}
