from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from decimal import Decimal
from threading import Barrier

import pytest
from audit.models import AuditEvent
from compensation.models import CompensationAssignment
from django.contrib.auth.models import Group
from django.db import connections
from django.test import Client
from django.utils import timezone
from employees.models import Employee, EmployeeAssignment
from organization.models import Unit, UnitAccess


def client_for(django_user_model, email, *roles):
    user = django_user_model.objects.create_user(email=email)
    user.groups.set([Group.objects.get_or_create(name=role)[0] for role in roles])
    client = Client()
    client.force_login(user)
    return client


@pytest.fixture
def hr(django_user_model):
    return client_for(django_user_model, "hr-salary@example.test", "HR", "HR_MANAGER")


@pytest.fixture
def employee():
    return Employee.objects.create(employee_code="0101", full_name="Synthetic Salary")


def save(client, employee, start, amount="1000000", code="GAJI_POKOK"):
    return client.post(
        f"/api/employees/{employee.pk}/compensation/",
        {"component_code": code, "amount": amount, "effective_from": start},
        content_type="application/json",
    )


def periods(employee):
    return list(
        CompensationAssignment.objects.filter(employee=employee)
        .order_by("effective_from")
        .values_list("amount", "effective_from", "effective_until")
    )


@pytest.mark.django_db
def test_later_date_closes_open_row_and_opens_new_one(hr, employee):
    assert save(hr, employee, "2026-01-01", "1600000").status_code == 200
    response = save(hr, employee, "2026-03-01", "1700000")
    assert response.status_code == 200
    assert [row["amount"] for row in response.json()] == ["1700000.00", "1600000.00"]
    assert periods(employee) == [
        (Decimal("1600000.00"), date(2026, 1, 1), date(2026, 3, 1)),
        (Decimal("1700000.00"), date(2026, 3, 1), None),
    ]


@pytest.mark.django_db
def test_same_date_corrects_the_open_row(hr, employee):
    save(hr, employee, "2026-01-01", "1600000")
    assert save(hr, employee, "2026-01-01", "1650000").status_code == 200
    assert periods(employee) == [(Decimal("1650000.00"), date(2026, 1, 1), None)]


@pytest.mark.django_db
def test_components_are_independent(hr, employee):
    save(hr, employee, "2026-03-01", "1600000")
    assert save(hr, employee, "2026-01-01", "200000", "TUNJ_TRANSPORT").status_code == 200
    assert CompensationAssignment.objects.filter(effective_until__isnull=True).count() == 2


@pytest.mark.django_db
@pytest.mark.parametrize("start", ["2025-12-31", "2026-02-15"])
def test_dates_before_the_latest_period_are_rejected(hr, employee, start):
    CompensationAssignment.objects.create(
        employee=employee,
        component_code="GAJI_POKOK",
        amount=Decimal("100"),
        effective_from=date(2026, 1, 1),
        effective_until=date(2026, 3, 1),
    )
    response = save(hr, employee, start)
    assert response.status_code == 400
    assert "effective_from" in response.json()
    assert len(periods(employee)) == 1
    assert not AuditEvent.objects.exists()


@pytest.mark.django_db
def test_earlier_date_than_open_row_is_rejected(hr, employee):
    save(hr, employee, "2026-03-01")
    response = save(hr, employee, "2026-02-01", "2000000")
    assert response.status_code == 400
    assert periods(employee) == [(Decimal("1000000.00"), date(2026, 3, 1), None)]


@pytest.mark.django_db
@pytest.mark.parametrize(
    "body",
    [
        {"component_code": "KINERJA", "amount": "1", "effective_from": "2026-01-01"},
        {"component_code": "gaji_pokok", "amount": "1", "effective_from": "2026-01-01"},
        {"component_code": "GAJI_POKOK", "amount": "-1", "effective_from": "2026-01-01"},
        {"component_code": "GAJI_POKOK", "amount": "1.001", "effective_from": "2026-01-01"},
        {"component_code": "GAJI_POKOK", "amount": "1", "effective_from": "01/01/2026"},
        {"component_code": "GAJI_POKOK", "amount": "1"},
    ],
)
def test_invalid_input_is_rejected(hr, employee, body):
    response = hr.post(
        f"/api/employees/{employee.pk}/compensation/", body, content_type="application/json"
    )
    assert response.status_code == 400
    assert not CompensationAssignment.objects.exists()
    assert not AuditEvent.objects.exists()


@pytest.mark.django_db
def test_unknown_employee_is_not_found(hr):
    response = hr.post(
        "/api/employees/00000000-0000-0000-0000-000000000000/compensation/",
        {"component_code": "GAJI_POKOK", "amount": "1", "effective_from": "2026-01-01"},
        content_type="application/json",
    )
    assert response.status_code == 404


@pytest.mark.django_db
def test_current_amounts_list_returns_amounts_effective_today(hr, employee):
    today = timezone.localdate()
    other = Employee.objects.create(employee_code="0102", full_name="Synthetic Unpaid")
    for code, amount, start, end in [
        ("GAJI_POKOK", "1", today - timedelta(days=60), today - timedelta(days=30)),
        ("GAJI_POKOK", "2", today - timedelta(days=30), today + timedelta(days=1)),
        ("GAJI_POKOK", "3", today + timedelta(days=1), None),
        ("TUNJ_JABATAN", "4", today, None),
        ("LEGACY_CODE", "5", today, None),
    ]:
        CompensationAssignment.objects.create(
            employee=employee,
            component_code=code,
            amount=Decimal(amount),
            effective_from=start,
            effective_until=end,
        )
    response = hr.get("/api/employees/compensation/")
    assert response.status_code == 200
    rows = {row["id"]: row for row in response.json()}
    assert rows[str(employee.pk)]["amounts"] == {"GAJI_POKOK": "2.00", "TUNJ_JABATAN": "4.00"}
    assert rows[str(employee.pk)]["full_name"] == employee.full_name
    assert rows[str(other.pk)]["amounts"] == {}


@pytest.mark.django_db
@pytest.mark.parametrize("roles", [("KEPALA_UNIT",), ("FINANCE",), ("HR_MANAGER",), ()])
def test_non_hr_cannot_read_or_write_amounts(django_user_model, employee, roles):
    unit = Unit.objects.create(code="SAL-A", name="Synthetic Salary Unit")
    EmployeeAssignment.objects.create(employee=employee, unit=unit, effective_from=date(2020, 1, 1))
    CompensationAssignment.objects.create(
        employee=employee,
        component_code="GAJI_POKOK",
        amount=Decimal("7654321"),
        effective_from=date(2020, 1, 1),
    )
    client = client_for(django_user_model, "other@example.test", *roles)
    if roles == ("KEPALA_UNIT",):
        # A Kepala Divisi can read this employee, but never the salary.
        UnitAccess.objects.create(user=django_user_model.objects.get(), unit=unit)
        listed = client.get("/api/employees/")
        assert listed.status_code == 200
        assert [row["id"] for row in listed.json()] == [str(employee.pk)]
        assert "7654321" not in listed.content.decode()
    responses = [
        client.get("/api/employees/compensation/"),
        client.get(f"/api/employees/{employee.pk}/compensation/"),
        save(client, employee, "2026-01-01", "1"),
    ]
    assert [response.status_code for response in responses] == [403, 403, 403]
    assert all("7654321" not in response.content.decode() for response in responses)
    assert periods(employee) == [(Decimal("7654321.00"), date(2020, 1, 1), None)]
    assert not AuditEvent.objects.exists()


@pytest.mark.django_db
def test_anonymous_cannot_read_or_write_amounts(employee):
    client = Client()
    assert client.get("/api/employees/compensation/").status_code in (401, 403)
    assert save(client, employee, "2026-01-01").status_code in (401, 403)


@pytest.mark.django_db
def test_audit_records_component_without_amounts(hr, employee):
    save(hr, employee, "2026-01-01", "1234567")
    save(hr, employee, "2026-02-01", "7654321", "TUNJ_KEAHLIAN")
    events = list(AuditEvent.objects.order_by("pk"))
    assert [(event.action, event.target_id) for event in events] == [
        ("compensation.changed", employee.pk)
    ] * 2
    assert [event.changes for event in events] == [
        {"component_code": "GAJI_POKOK"},
        {"component_code": "TUNJ_KEAHLIAN"},
    ]
    response = hr.get("/api/audit-events/")
    assert response.status_code == 200
    body = response.content.decode()
    assert "1234567" not in body and "7654321" not in body
    result = response.json()["results"][0]
    assert result["action_label"] == "Gaji pegawai diubah"
    assert result["target"] == {
        "type": "employee",
        "id": str(employee.pk),
        "label": employee.full_name,
    }
    assert result["changes"] == {}
    assert hr.get("/api/audit-events/?action=compensation.changed").json()["count"] == 2


@pytest.mark.django_db(transaction=True)
def test_concurrent_saves_do_not_overlap(django_user_model, monkeypatch):
    from compensation.serializers import CompensationWriteSerializer

    employee = Employee.objects.create(employee_code="0103", full_name="Synthetic Race")
    hr = django_user_model.objects.create_user(email="hr-race@example.test")
    hr.groups.add(Group.objects.create(name="HR"))
    barrier = Barrier(2, timeout=20)
    original = CompensationWriteSerializer.is_valid

    def is_valid(serializer, *args, **kwargs):
        result = original(serializer, *args, **kwargs)
        barrier.wait()  # Both requests validate before either takes the lock.
        return result

    monkeypatch.setattr(CompensationWriteSerializer, "is_valid", is_valid)

    def send(args):
        start, amount = args
        connections.close_all()
        try:
            client = Client()
            client.force_login(hr)
            return save(client, employee, start, amount).status_code
        finally:
            connections.close_all()

    with ThreadPoolExecutor(max_workers=2) as pool:
        statuses = list(pool.map(send, [("2026-01-01", "100"), ("2026-02-01", "200")]))
    rows = periods(employee)
    assert sorted(statuses) in ([200, 200], [200, 400])
    assert len([row for row in rows if row[2] is None]) == 1
    for (_, _, until), (_, start, _) in zip(rows, rows[1:]):
        assert until is not None and until <= start
    assert AuditEvent.objects.count() == statuses.count(200)
