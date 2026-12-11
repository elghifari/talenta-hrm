from datetime import date

import pytest
from audit.models import AuditEvent
from compensation.models import CompensationAssignment
from playwright.sync_api import expect

pytestmark = pytest.mark.django_db(transaction=True)


def test_hr_sets_salary_and_manager_cannot_see_it(
    page, login, logout, db_call, live_server, synthetic_data
):
    own = synthetic_data.records["own"]
    db_call(
        lambda: CompensationAssignment.objects.create(
            employee=own,
            component_code="GAJI_POKOK",
            amount=1600000,
            effective_from=date(2020, 1, 1),
        )
    )
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    login(page)
    page.get_by_role("link", name="Gaji", exact=True).click()
    expect(page.get_by_role("heading", name="Gaji", exact=True)).to_be_visible()
    row = page.locator("tr", has=page.get_by_role("button", name=own.full_name, exact=True))
    expect(row).to_contain_text("Rp 1.600.000")
    row.get_by_role("button", name=own.full_name, exact=True).click()
    dialog = page.get_by_role("dialog", name=f"Gaji {own.full_name}", exact=True)
    expect(dialog.get_by_text("1 Jan 2020 – sekarang")).to_be_visible()
    dialog.get_by_label("Komponen", exact=True).select_option("TUNJ_TRANSPORT")
    dialog.get_by_label("Jumlah (Rp)", exact=True).fill("250.000")
    dialog.get_by_label("Berlaku mulai", exact=True).fill("2020-02-01")
    dialog.get_by_role("button", name="Simpan gaji", exact=True).click()
    expect(dialog.get_by_role("status")).to_have_text("Gaji tersimpan.")
    dialog.get_by_role("button", name="Tutup", exact=True).first.click()
    expect(dialog).to_have_count(0)
    expect(row).to_contain_text("Rp 250.000")
    assert db_call(
        lambda: list(
            CompensationAssignment.objects.filter(employee=own)
            .order_by("component_code")
            .values_list("component_code", "amount", "effective_until")
        )
    ) == [("GAJI_POKOK", 1600000, None), ("TUNJ_TRANSPORT", 250000, None)]
    assert db_call(lambda: list(AuditEvent.objects.values_list("action", "changes"))) == [
        ("compensation.changed", {"component_code": "TUNJ_TRANSPORT"})
    ]
    assert errors == []

    logout(page)
    login(page, "manager")
    expect(page.get_by_role("link", name=own.full_name, exact=True)).to_be_visible()
    assert page.get_by_role("link", name="Gaji", exact=True).count() == 0
    request = page.context.request
    for path in ("/api/employees/compensation/", f"/api/employees/{own.pk}/compensation/"):
        response = request.get(live_server.url + path)
        assert response.status == 403
        assert "1600000" not in response.text()
