define('custom:views/task/list', ['crm:views/task/record/list', 'custom:views/record/sort-pick'], (Dep, sortPick) => sortPick(Dep,
    { name: 'משימה', contact: 'לקוח', status: 'מצב ודחיפות', dateEnd: 'לביצוע עד', assignedUser: 'נציג' },
    ['createdAt', 'dateEnd', 'priority', 'status']));
