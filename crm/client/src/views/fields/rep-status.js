// The status of the rep as buttons: one click chooses and saves
define('custom:views/fields/rep-status', ['views/fields/enum'], (Dep) => class extends Dep {
    detailTemplateContent = '<div class="rep-choice" role="group">{{#each choices}}<button type="button" class="rep-pill{{#if on}} on{{/if}}" data-action="repChoose" data-value="{{value}}" aria-pressed="{{#if on}}true{{else}}false{{/if}}"{{#unless ../canEdit}} disabled{{/unless}}>{{label}}</button>{{/each}}</div>';

    data() {
        const now = this.model.get(this.name) || '';
        return {
            ...super.data(),
            canEdit: this.getAcl().checkModel(this.model, 'edit'),
            choices: this.params.options.map((value) => ({ value, label: this.translatedOptions?.[value] ?? value, on: value === now })),
        };
    }

    setup() {
        super.setup();
        this.addActionHandler('repChoose', async (event, target) => {
            const value = target.dataset.value;
            if (value === (this.model.get(this.name) || '')) return;
            this.element.querySelectorAll('button').forEach((b) => { b.disabled = true; });
            try {
                await this.model.save({ [this.name]: value }, { patch: true, wait: true });
                Espo.Ui.success('הסטטוס נשמר');
            } finally {
                await this.reRender();
            }
        });
    }
});
