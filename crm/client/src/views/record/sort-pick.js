// The card lists: one title over each column, and one small choice of how to sort, with a button that turns the order around
define('custom:views/record/sort-pick', [], () => (Dep, titles, fields) => class extends Dep {
    afterRender() {
        super.afterRender();
        const list = this.element?.querySelector(':scope > .list, :scope .list');
        if (!list || !list.querySelector('thead') || this.element.closest('.panel, .modal') || this.element.querySelector('.sort-pick')) return;
        for (const [name, title] of Object.entries(titles)) {
            const cell = list.querySelector(`thead th[data-name="${name}"]`);
            if (cell) cell.dataset.title = title; // drawn in urban.css on a wide screen, where the cards are
        }
        const { orderBy, order } = this.collection;
        const bar = document.createElement('div');
        bar.className = 'sort-pick';
        const label = document.createElement('label');
        label.textContent = 'מיון לפי ';
        const select = document.createElement('select');
        for (const name of fields.includes(orderBy) || !orderBy ? fields : [orderBy, ...fields]) {
            select.add(new Option(this.translate(name, 'fields', this.entityType), name, false, name === orderBy));
        }
        label.append(select);
        const turn = document.createElement('button');
        const down = order === 'desc' || order === true;
        turn.type = 'button';
        turn.title = down ? 'מהגבוה לנמוך, לחיצה הופכת את הסדר' : 'מהנמוך לגבוה, לחיצה הופכת את הסדר';
        turn.setAttribute('aria-label', turn.title);
        turn.innerHTML = `<span class="fas fa-arrow-${down ? 'down' : 'up'}"></span>`;
        bar.append(label, turn);
        list.before(bar);
        turn.addEventListener('click', () => this.toggleSort(orderBy));
        select.addEventListener('change', () => {
            // Dates and numbers start from the newest and the highest. toggleSort turns the order that is set here
            const type = this.getMetadata().get(['entityDefs', this.entityType, 'fields', select.value, 'type']);
            this.collection.orderBy = select.value;
            this.collection.order = ['varchar', 'personName', 'enum'].includes(type) ? 'desc' : 'asc';
            this.toggleSort(select.value);
        });
    }
});
