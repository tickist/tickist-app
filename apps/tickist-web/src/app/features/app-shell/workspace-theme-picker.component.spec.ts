import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  elementsOfType,
  fixtureHost,
  requiredElement,
} from '../../../testing/dom';
import { WorkspaceThemePickerComponent } from './workspace-theme-picker.component';

describe('WorkspaceThemePickerComponent', () => {
  let emitted: string[];

  beforeEach(() => {
    emitted = [];
  });

  function render(theme: string) {
    const fixture = TestBed.createComponent(WorkspaceThemePickerComponent);
    fixture.componentRef.setInput('workspaceId', 'work-id');
    fixture.componentRef.setInput('workspaceName', 'Work');
    fixture.componentRef.setInput('theme', theme);
    fixture.componentInstance.themeChange.subscribe((value) =>
      emitted.push(value)
    );
    fixture.detectChanges();

    const host = fixtureHost(fixture);

    const radio = (value: string) =>
      requiredElement<HTMLInputElement>(
        host,
        `input[value="${value}"]`,
        HTMLInputElement
      );

    const colors = () =>
      elementsOfType(host, 'input[type="color"]', HTMLInputElement);

    return { fixture, radio, colors };
  }

  it('marks the current preset and emits another one', () => {
    const { radio, colors } = render('ocean');
    expect(radio('ocean').checked).toBe(true);
    expect(colors()).toHaveLength(0);

    radio('rose').click();
    expect(emitted).toEqual(['rose']);
  });

  it('starts custom colors from the current preset', () => {
    const { radio } = render('ocean');
    radio('custom').click();
    expect(emitted).toEqual(['#06b6d4,#0e5a75']);
  });

  it('saves a custom color once it is chosen, not while it is dragged', () => {
    const { colors } = render('#ff8800,#102030');
    const [accent, background] = colors();
    expect(accent.value).toBe('#ff8800');
    expect(background.value).toBe('#102030');

    accent.value = '#00aa00';
    accent.dispatchEvent(new Event('input'));
    expect(emitted).toEqual([]);

    accent.dispatchEvent(new Event('change'));
    expect(emitted).toEqual(['#00aa00,#102030']);
  });

  it('keeps the custom colors while a preset is tried out', () => {
    const { fixture, radio } = render('#ff8800,#102030');
    fixture.componentRef.setInput('theme', 'rose');
    fixture.detectChanges();
    expect(radio('rose').checked).toBe(true);

    radio('custom').click();
    expect(emitted).toEqual(['#ff8800,#102030']);
  });
});
