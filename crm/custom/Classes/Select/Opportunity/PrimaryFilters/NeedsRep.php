<?php
namespace Espo\Custom\Classes\Select\Opportunity\PrimaryFilters;

use Espo\Core\Select\Primary\Filter;
use Espo\ORM\Query\SelectBuilder;

/** Orders that stop until a person acts, unless the rep marked them as done. The statuses come from urban.deal_details in the database. */
class NeedsRep implements Filter
{
    public function apply(SelectBuilder $queryBuilder): void
    {
        $queryBuilder->where(['cUrbanOrderStatus' => ['ממתינה לתשלום', 'התשלום נדחה', 'נעצרה בבדיקה', 'מוקפאת: החזר חלקי'],
            'OR' => [['cRepStatus' => null], ['cRepStatus!=' => 'Done']]]);
    }
}
