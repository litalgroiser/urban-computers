// All the tasks of a deal, open and done, as a wide card under "my work"
define('custom:views/opportunity/tasks', ['crm:views/record/panels/tasks'], (Dep) => class extends Dep {
    listLayout = {
        rows: [
            [{ name: 'name', link: true }],
            [{ name: 'status' }, { name: 'priority' }, { name: 'dateEnd' }, { name: 'assignedUser' }],
            [{ name: 'description' }]
        ]
    };
});
