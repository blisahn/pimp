import type { Area, Project } from "./model";

export function coloredField(area: Area) {
  return area.fields.find(field => field.colored);
}

export function projectFieldValues(area: Area, project: Project) {
  const labelField = coloredField(area);
  const subtitleField = area.fields.find(field => !field.colored);
  const value = (id?: number) => project.values.find(v => v.field_id === id)?.value;
  return {
    colorLabel: value(labelField?.id),
    subtitle: value(subtitleField?.id),
    otherValues: area.fields.flatMap(field => {
      if (field === labelField || field === subtitleField) return [];
      const text = value(field.id);
      return text ? [{ field, value: text }] : [];
    }),
  };
}
