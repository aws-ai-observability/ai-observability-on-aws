import React from 'react';

/** Give horizontally scrolling reference tables a labeled keyboard target. */
export default function LessonTable({label, children}: {label: string; children: React.ReactNode}) {
  return <div className="lesson-table" role="region" aria-label={label} tabIndex={0}>{children}</div>;
}
