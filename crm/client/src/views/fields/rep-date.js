// The day to call the customer back: plain text, and a small button that opens it for a change.
// Saving it also opens a task, see RepFollowUp.php
define('custom:views/fields/rep-date', ['views/fields/date'], (Dep) => class extends Dep {
    detailTemplateContent = '{{#if editing}}<div class="rep-date"><input type="date" class="form-control" value="{{day}}" aria-label="לחזור ללקוח בתאריך"><button type="button" class="btn btn-primary" data-action="repSaveDate">שמירה</button><button type="button" class="btn btn-default" data-action="repCancelDate">ביטול</button>{{#if day}}<button type="button" class="btn btn-default" data-action="repClearDate">הסרת התאריך</button>{{/if}}</div><p class="rep-hint">התאריך יופיע גם ב"המשימות שלי"</p>{{else}}<div class="rep-text{{#unless day}} empty{{/unless}}">{{#if day}}{{shown}}{{else}}עוד לא נקבע תאריך{{/if}}</div>{{#if canEdit}}<button type="button" class="rep-edit" data-action="repEditDate"><span class="fas fa-pen"></span> {{#if day}}עריכה{{else}}קביעת תאריך{{/if}}</button>{{/if}}{{/if}}';

    data() {
        const day = this.model.get(this.name) || '';
        return { ...super.data(), day, shown: day.split('-').reverse().join('/'), editing: this.editing, canEdit: this.getAcl().checkModel(this.model, 'edit') };
    }

    setup() {
        super.setup();
        const show = async (editing) => {
            this.editing = editing;
            await this.reRender();
            if (editing) this.element.querySelector('input').focus();
        };
        const save = async (day, message) => {
            const buttons = [...this.element.querySelectorAll('button')];
            buttons.forEach((b) => { b.disabled = true; });
            try {
                await this.model.save({ [this.name]: day }, { patch: true, wait: true });
            } catch (e) {
                buttons.forEach((b) => { b.disabled = false; }); // stays open, so nothing has to be chosen again
                return;
            }
            Espo.Ui.success(message);
            this.model.trigger('update-all'); // the list of tasks at the side
            await show(false);
        };
        this.addActionHandler('repEditDate', () => show(true));
        this.addActionHandler('repCancelDate', () => show(false));
        this.addActionHandler('repSaveDate', () => {
            const day = this.element.querySelector('input').value;
            if (!day) return Espo.Ui.warning('צריך לבחור תאריך');
            return save(day, 'התאריך נשמר');
        });
        this.addActionHandler('repClearDate', () => save(null, 'התאריך הוסר'));
    }
});
