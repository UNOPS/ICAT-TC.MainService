import { config, of, throwError } from 'rxjs';
import { AuditDetailService } from './audit_detail.service';

describe('AuditDetailService.log', () => {
  const originalOnUnhandledError = config.onUnhandledError;
  let onUnhandledError: jest.Mock;
  let stderr: string[];
  let writeSpy: jest.SpyInstance;

  beforeEach(() => {
    // RxJS hands an error that no subscriber handles to this hook, and by default
    // rethrows it in a setTimeout, which exits the Node process.
    onUnhandledError = jest.fn();
    config.onUnhandledError = onUnhandledError;
    stderr = [];
    writeSpy = jest.spyOn(process.stderr, 'write').mockImplementation((chunk: any) => {
      stderr.push(String(chunk));
      return true;
    });
  });

  afterEach(() => {
    config.onUnhandledError = originalOnUnhandledError;
    writeSpy.mockRestore();
  });

  function serviceWith(post: jest.Mock): AuditDetailService {
    return new AuditDetailService(null, null, { post } as any);
  }

  it('logs a failed audit POST instead of raising an unhandled error', () => {
    const error: any = new Error('Request failed with status code 500');
    error.isAxiosError = true;
    error.config = { method: 'post', url: 'https://audit.example/audit/log', headers: { 'api-key': 'service-key-value' } };
    error.response = { status: 500 };
    const service = serviceWith(jest.fn(() => throwError(() => error)));

    expect(() => service.log({ description: 'Create user', actionStatus: 'Created successfully', userName: 'someone' })).not.toThrow();

    expect(onUnhandledError).not.toHaveBeenCalled();
    const entry = JSON.parse(stderr.join('').trim());
    expect(entry).toMatchObject({
      severity: 'ERROR',
      component: 'audit-log',
      audit: { description: 'Create user', actionStatus: 'Created successfully' },
      error: { request: { method: 'POST', url: 'https://audit.example/audit/log' }, responseStatus: 500 },
    });
    expect(stderr.join('')).not.toContain('service-key-value');
    expect(stderr.join('')).not.toContain('someone');
  });

  it('sends the entry with the service headers and a timeout, and logs nothing on success', () => {
    const post = jest.fn(() => of({ status: 201 }));
    const body = { description: 'Create user', actionStatus: 'Created successfully' };

    serviceWith(post).log(body);

    expect(post).toHaveBeenCalledWith(expect.stringMatching(/\/audit\/log$/), body, expect.objectContaining({ timeout: 10_000 }));
    expect(stderr).toEqual([]);
  });
});
