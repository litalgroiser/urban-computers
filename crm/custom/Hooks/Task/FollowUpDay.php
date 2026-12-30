<?php
namespace Espo\Custom\Hooks\Task;

use Espo\Core\Hook\Hook\AfterSave;
use Espo\ORM\Entity;
use Espo\ORM\EntityManager;
use Espo\ORM\Repository\Option\SaveOptions;

/**
 * The other direction of RepFollowUp: a rep who moves the task to another day sees the same day on the deal, lead or customer.
 *
 * @implements AfterSave<Entity>
 */
class FollowUpDay implements AfterSave
{
    public function __construct(private EntityManager $entityManager) {}

    public function afterSave(Entity $entity, SaveOptions $options): void
    {
        if (!$entity->get('cRepFollowUp') || !in_array($entity->get('status'), ['Not Started', 'Started'])
            || !($entity->isAttributeChanged('dateEndDate') || $entity->isAttributeChanged('dateEnd'))) {
            return;
        }
        $day = $entity->get('dateEndDate');
        if (!$day && $entity->get('dateEnd')) { // with an hour the time is kept in UTC
            $day = (new \DateTime($entity->get('dateEnd'), new \DateTimeZone('UTC')))->setTimezone(new \DateTimeZone('Asia/Jerusalem'))->format('Y-m-d');
        }
        $parent = $day && $entity->get('parentId') ? $this->entityManager->getEntityById($entity->get('parentType'), $entity->get('parentId')) : null;
        if ($parent && $parent->hasAttribute('cRepNextDate') && $parent->get('cRepNextDate') !== $day) {
            $parent->set('cRepNextDate', $day);
            // Without hooks: the task already has this day
            $this->entityManager->saveEntity($parent, ['skipHooks' => true]);
        }
    }
}
