from employees.models import Employee
from organization.models import Branch, Division

ACTIONS = {
    "employee.created": "Pegawai ditambahkan",
    "employee.updated": "Data pegawai diubah",
    "compensation.changed": "Gaji pegawai diubah",
    "branch.created": "Unit ditambahkan",
    "branch.updated": "Unit diubah",
    "division.created": "Divisi ditambahkan",
    "division.updated": "Divisi diubah",
    "division.deleted": "Divisi dihapus",
    "division.settings_changed": "Pengaturan divisi diubah",
    "contract.draft_created": "Draf PKWT dibuat",
    "contract.draft_updated": "Draf PKWT diubah",
    "contract.document_generated": "Dokumen PKWT dibuat",
}
TARGETS = {
    "employee": (Employee, "full_name"),
    "branch": (Branch, "name"),
    "division": (Division, "name"),
}


# Salary events target the employee; their changes are never presented.
KINDS = {"compensation": "employee"}


def kind_of(action):
    kind = action.split(".")[0]
    return KINDS.get(kind, kind)


def safe_changes(event):
    if event.action != "division.settings_changed" or not isinstance(event.changes, dict):
        return {}
    changes = {}
    for key in ("kinerja_enabled", "pelimpahan_enabled"):
        item = event.changes.get(key)
        if (
            isinstance(item, dict)
            and type(item.get("old")) is bool
            and type(item.get("new")) is bool
        ):
            changes[key] = {"old": item["old"], "new": item["new"]}
    return changes


def present_events(events):
    labels = {}
    for kind, (model, field) in TARGETS.items():
        ids = {
            event.target_id
            for event in events
            if event.action in ACTIONS and kind_of(event.action) == kind
        }
        if ids:
            labels[kind] = dict(model.objects.filter(pk__in=ids).values_list("pk", field))
    result = []
    for event in events:
        kind = kind_of(event.action) if event.action in ACTIONS else "unknown"
        result.append(
            {
                "id": event.pk,
                "created_at": event.created_at.isoformat(),
                "actor": {"id": event.actor_id, "email": event.actor.email},
                "action": event.action,
                "action_label": ACTIONS.get(event.action, "Aktivitas lain"),
                "target": {
                    "type": kind,
                    "id": str(event.target_id),
                    "label": labels.get(kind, {}).get(event.target_id),
                },
                "changes": safe_changes(event),
            }
        )
    return result
