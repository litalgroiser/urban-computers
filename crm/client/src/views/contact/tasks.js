// The tasks on a customer card: also the ones that were opened on the customer's deals
define('custom:views/contact/tasks', ['crm:views/record/panels/tasks'], (Dep) => class extends Dep {
    setup() {
        super.setup();
        this.link = 'tasksPrimary';
        this.url = `${this.model.entityType}/${this.model.id}/${this.link}`;
        if (this.collection) this.collection.url = this.url;
    }
});
