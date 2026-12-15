import { fireEvent, screen } from '@testing-library/react';

/** Chooses "At a set time" and fills the shared date and time of the composer. */
export function setSharedTime(value: string, label = 'Date and time'): void {
  const radio = screen.getByRole('radio', { name: 'At a set time' });
  if (!(radio as HTMLInputElement).checked) fireEvent.click(radio);
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

/** The shared caption field. */
export const sharedCaption = (): HTMLElement => screen.getByLabelText('Caption (all accounts)');
