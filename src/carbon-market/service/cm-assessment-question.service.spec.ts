import { InternalServerErrorException, Logger } from '@nestjs/common';
import { QueryFailedError } from 'typeorm';
import { CMAssessmentQuestionService } from './cm-assessment-question.service';
import { CMAssessmentQuestionController } from '../controller/cm-assessment-question.controller';

/**
 * saveResult's error handling and write ordering. The service is built
 * without its constructor (TypeOrmCrudService needs real entity metadata), and
 * only the repositories saveResult touches are stubbed.
 */
describe('CMAssessmentQuestionService.saveResult', () => {
  const ASSESSMENT_ID = 7;
  let calls: string[];
  let service: any;
  let logger: { error: jest.Mock };

  const queryBuilder = (onExecute: () => Promise<unknown>, count = 1) => {
    const qb: any = {};
    for (const m of ['update', 'set', 'where', 'innerJoin']) qb[m] = jest.fn(() => qb);
    qb.execute = jest.fn(onExecute);
    qb.getCount = jest.fn(async () => count);
    return qb;
  };

  /** Resolves on a later macrotask, so a missing await is observable. */
  const later = <T>(value: T, label: string) =>
    new Promise<T>((resolve) =>
      setTimeout(() => {
        calls.push(label);
        resolve(value);
      }, 5),
    );

  beforeEach(() => {
    calls = [];
    logger = { error: jest.fn() };
    service = Object.create(CMAssessmentQuestionService.prototype);
    Object.assign(service, {
      logger,
      repo: { save: jest.fn(async (q) => ({ ...q, id: 100 })) },
      sdgAssessmentRepo: { find: jest.fn(async () => []), save: jest.fn() },
      assessmentAnswerRepo: {
        save: jest.fn(async (a) => a),
        find: jest.fn(async () => []),
      },
      assessmentQuestionRepo: {
        find: jest.fn(async () => []),
        update: jest.fn(),
        createQueryBuilder: jest.fn(() => queryBuilder(async () => undefined)),
      },
      assessmentRepo: {
        save: jest.fn((a) => later(a, 'assessment.save')),
        createQueryBuilder: jest.fn(() =>
          queryBuilder(() => later(undefined, 'assessment.tcValueUpdate')),
        ),
      },
      parameterRequestRepo: { save: jest.fn(async () => []) },
      resultsRepo: {
        findOne: jest.fn(async () => null),
        save: jest.fn(async (r) => r),
      },
      assessmentCMDetailService: {},
    });
    jest
      .spyOn(service, 'calculateResult')
      .mockResolvedValue({ process_score: 2, outcome_score: { outcome_score: 1 } });
  });

  const directSubmit = () =>
    service.saveResult(
      [{ question: { id: 1 }, comment: 'x', relevance: 2 }],
      { id: ASSESSMENT_ID, assessment_approach: 'DIRECT' },
      false,
      '',
      'prose',
      undefined,
    );

  it('throws a generic 500 when a question row fails to save, without leaking SQL', async () => {
    service.repo.save.mockRejectedValue(
      new QueryFailedError(
        'UPDATE cm_assessment_question SET comment = ? WHERE id = ?',
        ['private justification text', 42],
        new Error('Data too long for column comment'),
      ),
    );

    const saving = directSubmit();
    await expect(saving).rejects.toBeInstanceOf(InternalServerErrorException);
    const error = await saving.catch((e) => e);

    const body = JSON.stringify(error.getResponse());
    expect(body).not.toContain('UPDATE');
    expect(body).not.toContain('private justification text');
    expect(error.getResponse()).toMatchObject({
      statusCode: 500,
      message: 'Failed to save the assessment result',
    });
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining(`assessmentId=${ASSESSMENT_ID}`),
      expect.stringContaining('Data too long'),
    );
    // The loop stops: no answers are written after a failed question row.
    expect(service.assessmentAnswerRepo.save).not.toHaveBeenCalled();
  });

  it('waits for the assessment save and the TC value before resolving, in that order', async () => {
    await directSubmit();

    expect(calls).toEqual(['assessment.save', 'assessment.tcValueUpdate']);
  });

  it('rejects instead of leaving an unhandled rejection when the TC value update fails', async () => {
    service.assessmentRepo.createQueryBuilder.mockReturnValue(
      queryBuilder(async () => {
        throw new Error('connection lost');
      }),
    );

    await expect(directSubmit()).rejects.toBeInstanceOf(
      InternalServerErrorException,
    );
    expect(logger.error).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining('connection lost'),
    );
  });
});

describe('CMAssessmentQuestionController.saveResult', () => {
  const req: any = { result: [], assessment: { id: 1 }, isDraft: true };
  let audit: { getAuditDetails: jest.Mock; log: jest.Mock };
  let service: { saveResult: jest.Mock };
  let controller: CMAssessmentQuestionController;

  beforeEach(() => {
    audit = { getAuditDetails: jest.fn(async () => ({})), log: jest.fn() };
    service = { saveResult: jest.fn() };
    controller = new CMAssessmentQuestionController(
      service as any,
      undefined,
      audit as any,
      { getToolName: () => 'Carbon Market' } as any,
    );
  });

  it('audits success only after the save succeeds', async () => {
    service.saveResult.mockResolvedValue([{ id: 1 }]);

    await expect(controller.saveResult(req)).resolves.toEqual([{ id: 1 }]);
    expect(audit.log).toHaveBeenCalledTimes(1);
    expect(audit.log.mock.calls[0][0].actionStatus).toBe('Saved draft successfully');
  });

  it('audits only the failure and rethrows the service error unchanged', async () => {
    const failure = new InternalServerErrorException('Failed to save the assessment result');
    service.saveResult.mockRejectedValue(failure);

    await expect(controller.saveResult(req)).rejects.toBe(failure);
    expect(audit.log).toHaveBeenCalledTimes(1);
    expect(audit.log.mock.calls[0][0].actionStatus).toBe('Failed to save draft');
  });
});

// Keep Nest's logger quiet if anything falls through to it.
Logger.overrideLogger(false);
