from rest_framework import serializers

from .models import CompensationAssignment

# Provisional pending HR confirmation. Kinerja and lembur are per-period payroll inputs, not here.
COMPONENTS = ["GAJI_POKOK", "TUNJ_TRANSPORT", "TUNJ_JABATAN", "TUNJ_KEAHLIAN", "TUNJ_LAINNYA"]


class CompensationSerializer(serializers.ModelSerializer):
    class Meta:
        model = CompensationAssignment
        fields = ["id", "component_code", "amount", "effective_from", "effective_until"]
        read_only_fields = fields


class CompensationWriteSerializer(serializers.Serializer):
    component_code = serializers.ChoiceField(
        COMPONENTS, error_messages={"invalid_choice": "Komponen gaji tidak dikenali."}
    )
    amount = serializers.DecimalField(max_digits=16, decimal_places=2, min_value=0)
    effective_from = serializers.DateField()
