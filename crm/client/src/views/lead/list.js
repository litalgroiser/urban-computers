define('custom:views/lead/list', ['views/record/list', 'custom:views/record/sort-pick'], (Dep, sortPick) => sortPick(Dep,
    { name: 'ליד ומצב', phoneNumber: 'טלפון ומייל', cUrbanInterest: 'במה מתעניינים', cUrbanExisting: 'כבר קנה אצלנו', assignedUser: 'נציג' },
    ['createdAt', 'cUrbanOpened', 'name', 'status']));
