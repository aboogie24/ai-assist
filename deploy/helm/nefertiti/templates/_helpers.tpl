{{- define "nefertiti.name" -}}{{ .Release.Name | trunc 40 | trimSuffix "-" }}{{- end }}

{{- define "nefertiti.labels" -}}
app.kubernetes.io/name: nefertiti
app.kubernetes.io/instance: {{ .Release.Name | quote }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ .Chart.Name }}-{{ .Chart.Version }}
{{- end }}

{{- define "nefertiti.selector" -}}
app.kubernetes.io/name: nefertiti
app.kubernetes.io/instance: {{ .Release.Name | quote }}
{{- end }}

{{- define "nefertiti.image" -}}{{ .root.Values.image.registry }}/{{ .name }}:{{ .root.Values.image.tag }}{{- end }}

{{/* One optional key from the owner's Secret, as an environment variable. */}}
{{- define "nefertiti.secretEnv" -}}
- name: {{ .key }}
  valueFrom:
    secretKeyRef:
      name: {{ required "existingSecret is required: the name of a Secret holding at least POSTGRES_PASSWORD" .root.Values.existingSecret }}
      key: {{ .key }}
      optional: {{ .optional | default false }}
{{- end }}

{{/* Where a pod may run, the same for all three. */}}
{{- define "nefertiti.placement" -}}
{{- with .Values.nodeSelector }}
nodeSelector: {{- toYaml . | nindent 2 }}
{{- end }}
{{- with .Values.tolerations }}
tolerations: {{- toYaml . | nindent 2 }}
{{- end }}
{{- end }}

{{/* The same hardening for every container: not root, no extra privileges, no kernel capabilities. */}}
{{- define "nefertiti.containerSecurity" -}}
allowPrivilegeEscalation: false
capabilities:
  drop: ["ALL"]
{{- end }}
