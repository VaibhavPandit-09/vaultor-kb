import { expect, it } from 'vitest';
import { inspectorPlacement } from './WorkspaceInspector';

it('keeps the existing one, two or three visible editor slots when docking', () => {
  expect(inspectorPlacement(760, 336, 1)).toBe('drawer');
  expect(inspectorPlacement(940, 336, 1)).toBe('docked');
  expect(inspectorPlacement(1080, 336, 2)).toBe('drawer');
  expect(inspectorPlacement(1250, 336, 2)).toBe('docked');
  expect(inspectorPlacement(1250, 336, 3)).toBe('drawer');
  expect(inspectorPlacement(1650, 336, 3)).toBe('docked');
  expect(inspectorPlacement(620, 336, 3)).toBe('drawer');
});
