// The opening of the home page: a greeting by name, what waits today, and buttons for the usual actions
define('custom:views/dashlets/welcome', ['views/dashlets/abstract/base'], (Dep) => class extends Dep {
    name = 'Welcome';

    templateContent = '<nav class="quick" aria-label="פעולות מהירות"><a href="#Task/create">משימה חדשה</a><a href="#Lead/create">ליד חדש</a><a href="#Call/create">שיחה חדשה</a><a href="#Meeting/create">פגישה חדשה</a><a href="#Calendar">היומן שלי</a></nav>';

    afterRender() {
        super.afterRender?.();
        this.greet();
    }

    actionRefresh() {
        return this.greet();
    }

    // The banner itself is drawn in urban.css. These two texts replace its default ones
    async greet() {
        const banner = document.querySelector('.dashboard-header');
        if (!banner) return;
        const hour = new Date().getHours();
        const time = hour < 5 ? 'לילה טוב' : hour < 12 ? 'בוקר טוב' : hour < 17 ? 'צהריים טובים' : 'ערב טוב';
        const user = this.getUser();
        // The CRM is shown as Dana's own, also when the admin opens it. Any other rep sees their own name
        const name = user.isAdmin() ? 'דנה' : user.get('firstName') || user.get('name');
        banner.dataset.title = `${time}, ${name}`;
        const count = async (url, data) => (await Espo.Ajax.getRequest(url, { maxSize: 1, select: 'id', ...data })).total;
        const [tasks, orders] = await Promise.all([
            count('Task', { primaryFilter: 'actual', where: [{ type: 'bool', value: ['onlyMy', 'shared'] }] }),
            count('Opportunity', { primaryFilter: 'needsRep' }),
        ]);
        const say = (n, one, many) => (n === 1 ? one : n + ' ' + many);
        banner.dataset.text = tasks + orders === 0 ? 'הכול מטופל, אין מה שמחכה לך כרגע'
            : 'מחכות לך: ' + [tasks && say(tasks, 'משימה אחת', 'משימות'), orders && say(orders, 'הזמנה אחת לטיפול', 'הזמנות לטיפול')].filter(Boolean).join(' ו־');
    }
});
