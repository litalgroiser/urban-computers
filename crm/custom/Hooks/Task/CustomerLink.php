<?php
namespace Espo\Custom\Hooks\Task;

use Espo\Core\Hook\Hook\BeforeSave;
use Espo\ORM\Entity;
use Espo\ORM\EntityManager;
use Espo\ORM\Repository\Option\SaveOptions;

/**
 * A task on a deal belongs to the customer of the deal as well, so it shows on the customer card.
 * The CRM only looks at the main contact of a deal, and the sync links the customer without marking one.
 *
 * @implements BeforeSave<Entity>
 */
class CustomerLink implements BeforeSave
{
    // After the CRM's own hook, which clears the customer when the deal changes
    public static int $order = 20;

    public function __construct(private EntityManager $entityManager) {}

    public function beforeSave(Entity $entity, SaveOptions $options): void
    {
        if ($entity->get('contactId') || $entity->get('parentType') !== 'Opportunity' || !$entity->get('parentId')) {
            return;
        }
        $deal = $this->entityManager->getEntityById('Opportunity', $entity->get('parentId'));
        $contact = $deal
            ? $this->entityManager->getRDBRepository('Opportunity')->getRelation($deal, 'contacts')->findOne()
            : null;
        if ($contact) {
            $entity->set(['contactId' => $contact->getId(), 'contactName' => $contact->get('name')]);
        }
    }
}
