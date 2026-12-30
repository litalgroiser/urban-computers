<?php
namespace Espo\Custom\Classes;

use Espo\Core\Hook\Hook\AfterSave;
use Espo\Entities\User;
use Espo\ORM\Entity;
use Espo\ORM\EntityManager;
use Espo\ORM\Repository\Option\SaveOptions;

/**
 * A rep writes a day to call the customer back, and a task for that day appears in the tasks of the rep.
 * One open task for a record: a new day moves it, status "done" completes it, removing the day cancels it.
 */
abstract class RepFollowUp implements AfterSave
{
    public function __construct(private EntityManager $entityManager, private User $user) {}

    public function afterSave(Entity $entity, SaveOptions $options): void
    {
        $changed = array_values(array_filter(['cRepNextDate', 'cRepStatus', 'cRepNote'],
            fn ($name) => $entity->hasAttribute($name) && $entity->isAttributeChanged($name)));
        if (!$changed) {
            return;
        }
        $task = $this->entityManager->getRDBRepository('Task')->where([
            'parentType' => $entity->getEntityType(), 'parentId' => $entity->getId(),
            'cRepFollowUp' => true, 'status' => ['Not Started', 'Started'],
        ])->findOne();
        $day = $entity->get('cRepNextDate');
        $done = $entity->hasAttribute('cRepStatus') && $entity->get('cRepStatus') === 'Done';
        if (!$day || $done) {
            if ($task) {
                $task->set('status', $done ? 'Completed' : 'Canceled');
                $this->entityManager->saveEntity($task);
            }
            return;
        }
        if (!$task) {
            // Only a new day opens a task. A note or a status does not bring back one that the rep already closed
            if (!in_array('cRepNextDate', $changed)) {
                return;
            }
            $rep = $entity->get('assignedUserId') ?: $this->user->getId();
            $task = $this->entityManager->getNewEntity('Task');
            $task->set(['cRepFollowUp' => true, 'status' => 'Not Started', 'priority' => 'High',
                'parentType' => $entity->getEntityType(), 'parentId' => $entity->getId(), 'assignedUserId' => $rep,
                'collaboratorsIds' => array_values(array_unique([$rep, $this->user->getId()]))]);
            $buyer = $entity->hasAttribute('cUrbanBuyer') ? $entity->get('cUrbanBuyer') : null;
            $task->set('name', mb_substr('לחזור ללקוח: ' . implode(', ', array_filter([$buyer, $entity->get('name')])), 0, 150));
        }
        $task->set(['dateEndDate' => $day, 'description' => $entity->get('cRepNote')]);
        $this->entityManager->saveEntity($task);
    }
}
