import { useEffect, useState } from "react";
import { api } from "../api";

const ALL = "all";

// Edited in the Django admin ("Platform rules").
export default function PlatformRules() {
  const [openKey, setOpenKey] = useState(null); // a rule's id, ALL, or null
  const [rules, setRules] = useState([]);
  const allOpen = openKey === ALL;

  useEffect(() => {
    api("rules/").then(setRules).catch(() => {}); // the page works without them
  }, []);

  if (!rules.length) return null;

  return (
    <section className="rules" aria-labelledby="platform-rules">
      <div className="rules-head">
        <div>
          <h2 id="platform-rules">Minimum Cashout Multipliers</h2>
          <p>Please read these platform rules before you deposit.</p>
        </div>
        <button className="rule-pill" aria-expanded={allOpen} onClick={() => setOpenKey(allOpen ? null : ALL)}>
          {allOpen ? "Tap to Collapse" : "Tap to Expand"}
        </button>
      </div>
      {rules.map((rule) => {
        const open = allOpen || openKey === rule.id;
        return (
          <div className={open ? "rule-card open" : "rule-card"} key={rule.id}>
            <h3>
              <button className="rule-toggle" aria-expanded={open} aria-controls={`rule-${rule.id}`}
                onClick={() => setOpenKey(open ? null : rule.id)}>
                <span className="rule-icon" aria-hidden="true">{rule.icon}</span>
                <span className="rule-body"><strong>{rule.title}</strong><small>{rule.summary}</small></span>
                <span className="chev" aria-hidden="true" />
              </button>
            </h3>
            <div className="rule-details" id={`rule-${rule.id}`}>
              <p>{rule.details}</p>
            </div>
          </div>
        );
      })}
    </section>
  );
}
