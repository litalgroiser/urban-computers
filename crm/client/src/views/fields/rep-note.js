// The notes of the rep: plain text, and a small button that opens them for writing
define('custom:views/fields/rep-note', ['views/fields/text'], (Dep) => class extends Dep {
    detailTemplateContent = '{{#if editing}}<textarea class="form-control rep-note" rows="4" aria-label="ההערות שלי" placeholder="מה סוכם עם הלקוח? מה הצעד הבא?">{{note}}</textarea><div class="rep-date"><button type="button" class="btn btn-primary" data-action="repSaveNote">שמירה</button><button type="button" class="btn btn-default" data-action="repCancelNote">ביטול</button></div>{{else}}<div class="rep-text{{#unless note}} empty{{/unless}}">{{#if note}}{{note}}{{else}}עוד אין הערות{{/if}}</div>{{#if canEdit}}<button type="button" class="rep-edit" data-action="repEditNote"><span class="fas fa-pen"></span> {{#if note}}עריכה{{else}}הוספת הערה{{/if}}</button>{{/if}}{{/if}}';

    data() {
        return { ...super.data(), note: this.model.get(this.name) || '', editing: this.editing, canEdit: this.getAcl().checkModel(this.model, 'edit') };
    }

    setup() {
        super.setup();
        const show = async (editing) => {
            this.editing = editing;
            await this.reRender();
            if (editing) this.element.querySelector('textarea').focus();
        };
        this.addActionHandler('repEditNote', () => show(true));
        this.addActionHandler('repCancelNote', () => show(false));
        this.addActionHandler('repSaveNote', async (event, target) => {
            const note = this.element.querySelector('textarea').value.trim();
            target.disabled = true;
            try {
                await this.model.save({ [this.name]: note || null }, { patch: true, wait: true });
            } catch (e) {
                target.disabled = false; // stays open with the text, so nothing is lost
                return;
            }
            Espo.Ui.success('ההערה נשמרה');
            await show(false);
        });
    }
});
