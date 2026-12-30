<?php
namespace Espo\Custom\Classes\Select\Contact\PrimaryFilters;

use Espo\Core\Select\Primary\Filter;
use Espo\ORM\Query\SelectBuilder;

/** Customers who bought at least once. Used by the home page. */
class Buyers implements Filter
{
    public function apply(SelectBuilder $queryBuilder): void
    {
        $queryBuilder->where(['cUrbanTotal>' => 0]);
    }
}
