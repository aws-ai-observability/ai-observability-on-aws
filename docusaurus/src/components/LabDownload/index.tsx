import React from 'react';
import useBaseUrl from '@docusaurus/useBaseUrl';

export default function LabDownload() {
  const url = useBaseUrl('/downloads/checkout-otel.zip');
  return <a className="button button--primary" href={url} download>Download the lab source</a>;
}
