{{- define "server.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "server.fullname" -}}
{{- if .Values.fullnameOverride -}}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- $name := default .Chart.Name .Values.nameOverride -}}
{{- if contains $name .Release.Name -}}
{{- .Release.Name | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{- define "server.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "server.labels" -}}
app.kubernetes.io/name: {{ include "server.name" . }}
helm.sh/chart: {{ include "server.chart" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
app.kubernetes.io/component: server
{{- if .Chart.AppVersion }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
{{- end }}
{{- end -}}

{{- define "server.selectorLabels" -}}
app.kubernetes.io/name: {{ include "server.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/component: server
{{- end -}}

{{/*
server.useBundledPostgres — true when the umbrella's bundled Postgres is
enabled AND the user hasn't overridden config.databaseUrl. In that case
DATABASE_URL comes from the <release>-postgres Secret rather than the
server's own config Secret.
*/}}
{{- define "server.useBundledPostgres" -}}
{{- $g := default (dict) .Values.global -}}
{{- $pg := default (dict) (index $g "postgres") -}}
{{- $bundled := default (dict) (index $pg "bundled") -}}
{{- $enabled := default false (index $bundled "enabled") -}}
{{- if and $enabled (not .Values.config.databaseUrl) (not .Values.config.existingSecret.enabled) -}}
true
{{- end -}}
{{- end -}}

{{/*
server.envFromSources — envFrom entries common to the migrations
initContainer and the main server container.

Three branches:
  • existingSecret.enabled  — slurp the user's Secret (every env from there)
  • bundled DB              — slurp BETTER_AUTH_* / CORS_ORIGIN from
                              chart-managed <release>-server-config AND
                              slurp DATABASE_URL from the umbrella's
                              <release>-postgres Secret
  • external DB (inline)    — slurp everything from <release>-server-config
                              (DATABASE_URL lives there too in this path)
*/}}
{{- define "server.envFromSources" -}}
{{- if .Values.config.existingSecret.enabled }}
envFrom:
  - secretRef:
      name: {{ .Values.config.existingSecret.secretName }}
{{- else if eq (include "server.useBundledPostgres" .) "true" }}
envFrom:
  - secretRef:
      name: {{ include "server.fullname" . }}-config
  - secretRef:
      name: {{ .Release.Name }}-postgres
{{- else }}
envFrom:
  - secretRef:
      name: {{ include "server.fullname" . }}-config
{{- end }}
{{- end -}}
