/** Whether a click event landed inside an interactive control that should handle it itself. */
export function isInteractiveTarget(event: MouseEvent): boolean {
  const target = event.target instanceof Element ? event.target : null;
  return target?.closest('a, button, input, select, textarea, label') != null;
}
