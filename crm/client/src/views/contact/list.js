define('custom:views/contact/list', ['views/record/list', 'custom:views/record/sort-pick'], (Dep, sortPick) => sortPick(Dep,
    { name: 'לקוח', phoneNumber: 'טלפון ומייל', cUrbanTotal: 'סך רכישות', cUrbanLastItems: 'קנייה אחרונה', assignedUser: 'נציג' },
    ['createdAt', 'name', 'cUrbanLastDate', 'cUrbanTotal', 'cUrbanCount']));
