import { describe, expect, it } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import FileSourceTokens from './FileSourceTokens';

describe('FileSourceTokens', () => {
  it('colours the text and keeps it identical to the file, line endings included', async () => {
    const content = 'const a = 1;\r\n// note\r\nexport default a;\n';
    const { container } = render(<pre><FileSourceTokens content={content} language="ts" /></pre>);
    expect(container.querySelector('pre')?.textContent).toBe(content);
    await waitFor(() => expect(container.querySelectorAll('.michi-code-token').length).toBeGreaterThan(3));
    expect(container.querySelector('pre')?.textContent).toBe(content);
  });
});
