/** Learning content is separate from the deployable solutions catalog. */
module.exports = {
  foundations: [
    {type: 'link', label: 'All learning tracks', href: '/learn/'},
    {type: 'category', label: 'Foundations', collapsed: false, items: ['foundations']},
    {type: 'category', label: 'Practice', collapsed: false, items: ['instrumentation-lab', 'checkout-incident', 'operations-workspace', 'aws-evidence', 'proactive-incidents', 'controlled-response', 'ai-workload-observability', 'platform-operations']},
    'glossary',
    {type: 'link', label: 'Explore AWS solutions', href: '/solutions/'},
  ],
};
