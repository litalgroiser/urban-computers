define('custom:views/opportunity/list', ['crm:views/opportunity/record/list', 'custom:views/record/sort-pick'], (Dep, sortPick) => sortPick(Dep,
    { name: 'עסקה ולקוח', cUrbanSummary: 'מה הוזמן', stage: 'שלב וסטטוס', amount: 'סכום', assignedUser: 'נציג' },
    ['createdAt', 'amount', 'cUrbanBuyer', 'stage']));
