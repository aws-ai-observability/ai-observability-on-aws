import React, {useId, useRef, useState} from 'react';
import styles from './styles.module.css';

const signals = [
  {id: 'metrics', title: 'Metrics', question: 'Is the service affected?', detail: 'Error rate rises just after the release. A metric shows the scope and timing of the change.', code: 'checkout.errors / checkout.requests\n\nBefore release   0.2%\nAfter release   12.4%', takeaway: 'Start with impact. Then look for an explanation.'},
  {id: 'logs', title: 'Logs', question: 'What happened in this request?', detail: 'A structured error describes the failed dependency call. The trace ID connects this record to the request.', code: '{\n  "service.name": "checkout",\n  "error": "inventory connection refused",\n  "trace_id": "4bf92f3577b34da6a3ce929d0e0e4736"\n}', takeaway: 'Use specific records to understand the failure.'},
  {id: 'traces', title: 'Traces', question: 'Where did the request fail?', detail: 'The checkout span contains a failed inventory call. A trace connects the work across service boundaries.', code: 'POST /checkout                 83 ms\n└─ inventory request           61 ms\n   └─ connection refused       ERROR', takeaway: 'Follow the request through its dependencies.'},
  {id: 'events', title: 'Events', question: 'What changed around that time?', detail: 'A deployment changed the inventory endpoint. Its timing supports a hypothesis that still needs validation.', code: '14:02   checkout v1.8 deployed\n14:03   dependency errors increase\n14:05   endpoint change identified', takeaway: 'A nearby change is a clue, not proof of causation.'},
];

export default function SignalExplorer() {
  const [active, setActive] = useState(0);
  const id = useId();
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  function onKeyDown(event: React.KeyboardEvent, index: number) {
    let next = index;
    if (event.key === 'ArrowRight') next = (index + 1) % signals.length;
    else if (event.key === 'ArrowLeft') next = (index - 1 + signals.length) % signals.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = signals.length - 1;
    else return;
    event.preventDefault(); setActive(next); buttons.current[next]?.focus();
  }
  return <div className={styles.explorer}>
    <div className={styles.topline}><span>CHECKOUT SERVICE</span><span>Illustrative incident</span></div>
    <div className={styles.tabs} role="tablist" aria-label="Explore incident signals">{signals.map((item, index) =>
      <button key={item.id} type="button" role="tab" id={`${id}-${item.id}`} aria-selected={active === index} aria-controls={`${id}-panel-${item.id}`} tabIndex={active === index ? 0 : -1} ref={el => {buttons.current[index] = el;}} onKeyDown={event => onKeyDown(event, index)} onClick={() => setActive(index)}>{item.title}</button>
    )}</div>
    {signals.map((signal, index) => <div key={signal.id} className={styles.panel} role="tabpanel" id={`${id}-panel-${signal.id}`} aria-labelledby={`${id}-${signal.id}`} tabIndex={0} hidden={active !== index}>
      <h3>{signal.question}</h3><p>{signal.detail}</p><pre><code>{signal.code}</code></pre><p className={styles.takeaway}>{signal.takeaway}</p>
    </div>)}
  </div>;
}
