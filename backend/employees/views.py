from collections.abc import Mapping

from audit.models import AuditEvent
from compensation.models import CompensationAssignment
from compensation.serializers import (
    COMPONENTS,
    CompensationSerializer,
    CompensationWriteSerializer,
)
from django.db import IntegrityError, transaction
from django.db.models import Q
from django.utils import timezone
from organization.models import UnitAccess
from rest_framework import mixins, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.generics import get_object_or_404
from rest_framework.response import Response

from .models import Employee
from .permissions import EmployeePermission, HRPermission
from .serializers import EmployeeSerializer


class EmployeeViewSet(
    mixins.CreateModelMixin,
    mixins.UpdateModelMixin,
    mixins.RetrieveModelMixin,
    mixins.ListModelMixin,
    viewsets.GenericViewSet,
):
    http_method_names = ["get", "post", "patch", "head", "options"]
    serializer_class = EmployeeSerializer
    permission_classes = [EmployeePermission]

    def create(self, request, *args, **kwargs):
        try:
            return super().create(request, *args, **kwargs)
        except IntegrityError as error:
            if not self._is_employee_code_conflict(error):
                raise
            raise ValidationError(
                {"employee_code": ["employee with this employee code already exists."]}
            ) from error

    @transaction.atomic
    def update(self, request, *args, **kwargs):
        try:
            return super().update(request, *args, **kwargs)
        except IntegrityError as error:
            if not self._is_employee_code_conflict(error):
                raise
            raise ValidationError(
                {"employee_code": ["employee with this employee code already exists."]}
            ) from error

    @staticmethod
    def _is_employee_code_conflict(error):
        cause = error.__cause__
        return (
            getattr(cause, "sqlstate", None) == "23505"
            and cause.diag.table_name == Employee._meta.db_table
            and cause.diag.constraint_name == "employees_employee_employee_code_key"
        )

    @action(detail=True, methods=["get", "post"], permission_classes=[HRPermission])
    def compensation(self, request, pk=None):
        if request.method == "POST":
            self._assign_compensation(request, pk)
        employee = self.get_object()
        history = employee.compensation_assignments.order_by("-effective_from", "component_code")
        return Response(CompensationSerializer(history, many=True).data)

    @transaction.atomic
    def _assign_compensation(self, request, pk):
        serializer = CompensationWriteSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        code, amount, start = (
            serializer.validated_data[key] for key in ("component_code", "amount", "effective_from")
        )
        # The employee row lock serializes concurrent saves for the same employee.
        employee = get_object_or_404(Employee.objects.select_for_update(), pk=pk)
        latest = (
            employee.compensation_assignments.filter(component_code=code)
            .order_by("-effective_from")
            .first()
        )
        if latest and (
            start < latest.effective_from
            or (latest.effective_until is not None and start < latest.effective_until)
        ):
            raise ValidationError(
                {"effective_from": ["Tanggal berlaku tidak boleh sebelum periode terakhir."]}
            )
        if latest and latest.effective_until is None and start == latest.effective_from:
            latest.amount = amount
            latest.save(update_fields=["amount"])
        else:
            if latest and latest.effective_until is None:
                latest.effective_until = start
                latest.save(update_fields=["effective_until"])
            CompensationAssignment.objects.create(
                employee=employee, component_code=code, amount=amount, effective_from=start
            )
        AuditEvent.objects.create(
            actor=request.user,
            action="compensation.changed",
            target_id=employee.pk,
            changes={"component_code": code},
        )

    @action(
        detail=False,
        methods=["get"],
        url_path="compensation",
        url_name="compensation-current",
        permission_classes=[HRPermission],
    )
    def current_compensation(self, request):
        today = timezone.localdate()
        amounts = {}
        rows = CompensationAssignment.objects.filter(
            Q(effective_until__isnull=True) | Q(effective_until__gt=today),
            effective_from__lte=today,
            component_code__in=COMPONENTS,
        ).values_list("employee_id", "component_code", "amount")
        for employee_id, code, amount in rows:
            amounts.setdefault(str(employee_id), {})[code] = str(amount)
        employees = self.get_serializer(self.get_queryset(), many=True).data
        return Response([{**row, "amounts": amounts.get(row["id"], {})} for row in employees])

    @transaction.atomic
    def perform_create(self, serializer):
        employee = serializer.save()
        AuditEvent.objects.create(
            actor=self.request.user, action="employee.created", target_id=employee.pk
        )

    @transaction.atomic
    def perform_update(self, serializer):
        employee = serializer.save()
        AuditEvent.objects.create(
            actor=self.request.user, action="employee.updated", target_id=employee.pk
        )

    def get_queryset(self):
        employees = Employee.objects.select_related("branch", "division").order_by("employee_code")
        if (
            self.action == "partial_update"
            and isinstance(self.request.data, Mapping)
            and {
                "branch",
                "division",
                "employment_status",
                "pkwt_type",
                "contract_expiry",
            }.intersection(self.request.data)
        ):
            employees = employees.select_for_update(of=("self",))
        if self.request.user.groups.filter(name="HR").exists():
            return employees
        today = timezone.localdate()
        unit_ids = UnitAccess.objects.filter(user=self.request.user).values("unit_id")
        return employees.filter(
            Q(assignments__effective_until__isnull=True)
            | Q(assignments__effective_until__gt=today),
            assignments__effective_from__lte=today,
            assignments__unit_id__in=unit_ids,
        ).distinct()
