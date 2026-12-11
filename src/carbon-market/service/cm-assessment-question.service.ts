import {
  HttpException,
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { TypeOrmCrudService } from '@nestjsx/crud-typeorm';
import { InjectRepository } from '@nestjs/typeorm';
import { CMAssessmentQuestion } from '../entity/cm-assessment-question.entity';
import { CMResultDto, CMScoreDto } from '../dto/cm-result.dto';
import { Assessment } from 'src/assessment/entities/assessment.entity';
import { CMAssessmentAnswer } from '../entity/cm-assessment-answer.entity';
import { In, Repository } from 'typeorm';
import { Results } from 'src/methodology-assessment/entities/results.entity';
import { Approach } from '../enum/answer-type.enum';
import { ParameterRequest } from 'src/data-request/entity/data-request.entity';
import { Tool } from 'src/data-request/enum/tool.enum';
import { Characteristics } from 'src/methodology-assessment/entities/characteristics.entity';
import { Category } from 'src/methodology-assessment/entities/category.entity';
import { CMQuestion } from '../entity/cm-question.entity';
import { CMAnswer } from '../entity/cm-answer.entity';
import { Criteria } from '../entity/criteria.entity';
import { Section } from '../entity/section.entity';
import { UsersService } from 'src/users/users.service';
import { IPaginationOptions, Pagination } from 'nestjs-typeorm-paginate';
import { MasterDataService } from 'src/shared/entities/master-data.service';
import { SdgAssessment } from 'src/investor-tool/entities/sdg-assessment.entity';
import { AssessmentCMDetailService } from './assessment-cm-detail.service';
import { CMDefaultValue } from '../entity/cm-default-value.entity';
import { CMAssessmentAnswerService } from './cm-assessment-answer.service';
import * as moment from 'moment';
import { ClimateAction } from 'src/climate-action/entity/climate-action.entity';
import { Country } from 'src/country/entity/country.entity';
import { PortfolioSdg } from 'src/investor-tool/entities/portfolio-sdg.entity';
import {
  averageRelevantScores,
  averageValidOutcomeScores,
  SDG_CLIMATE_ACTION_NUMBER,
  shouldFallbackGhgScaleToSdg13,
  shouldFallbackGhgSustainedToSdg13,
} from 'src/shared/outcome-ghg-fallback.util';
import {
  floorToHalf,
  floorToHalfOrNull,
} from 'src/shared/score-rounding.util';
import {
  collectProcessRelevance,
  latestRelevance,
  NOT_RELEVANT,
} from 'src/shared/cm-process-relevance.util';

@Injectable()
export class CMAssessmentQuestionService extends TypeOrmCrudService<CMAssessmentQuestion> {
  private readonly logger = new Logger(CMAssessmentQuestionService.name);

  constructor(
    @InjectRepository(CMAssessmentQuestion) repo,
    @InjectRepository(CMAssessmentAnswer)
    private assessmentAnswerRepo: Repository<CMAssessmentAnswer>,
    @InjectRepository(CMAssessmentQuestion)
    private assessmentQuestionRepo: Repository<CMAssessmentQuestion>,
    @InjectRepository(Results) private resultsRepo: Repository<Results>,
    @InjectRepository(Assessment)
    private assessmentRepo: Repository<Assessment>,
    @InjectRepository(ParameterRequest)
    private parameterRequestRepo: Repository<ParameterRequest>,
    @InjectRepository(SdgAssessment)
    private sdgAssessmentRepo: Repository<SdgAssessment>,
    @InjectRepository(CMDefaultValue)
    private cmDefaultValueRepo: Repository<CMDefaultValue>,
    private userService: UsersService,
    private masterDataService: MasterDataService,
    private assessmentCMDetailService: AssessmentCMDetailService,
    private cMAssessmentAnswerService: CMAssessmentAnswerService,
  ) {
    super(repo);
  }

  async create(question: CMAssessmentQuestion) {
    return await this.repo.save(question);
  }

  async deleteRemovedSDGS(assessmentId: number, selectedSDGS: number[]) {
    if (!Array.isArray(selectedSDGS)) selectedSDGS = [selectedSDGS];
    selectedSDGS = selectedSDGS.map((i) => +i);
    let savedSDGS = await this.sdgAssessmentRepo.find({
      where: { assessment: { id: assessmentId } },
    });
    if (savedSDGS.length > 0) {
      for (let ex of savedSDGS) {
        if (!selectedSDGS.find((o) => o === ex.sdg.id)) {
          let res = await this.sdgAssessmentRepo.delete({ id: ex.id });
          let assessmentQuestion = await this.repo.find({
            where: {
              assessment: { id: assessmentId },
              selectedSdg: { id: ex.sdg.id },
            },
          });
          let qids = assessmentQuestion.map((q) => q.id);
          let assessmentAnswers = await this.assessmentAnswerRepo.find({
            where: { assessment_question: { id: In(qids) } },
          });
          let aids = assessmentAnswers.map((a) => a.id);
          if (aids.length > 0) await this.assessmentAnswerRepo.delete(aids);
          if (qids.length > 0) await this.repo.delete(qids);
        }
      }
    }
  }

  async saveResult(
    result: CMResultDto[],
    assessment: Assessment,
    isDraft: boolean,
    name: string,
    type: string,
    expectedGHGMitigation: number,
    score = 1,
  ) {
    let a_ans: any[];
    let _answers = [];
    let allSdgs = [];
    let selectedSdgs = [];
    let savedSdgs = [];
    let exists = [];
    let results = [];
    results = [...result];

    try {
      for await (let res of results) {
        if (res.selectedSdg?.id !== undefined) allSdgs.push(res.selectedSdg);
        if (
          res.selectedSdg?.id !== undefined &&
          !savedSdgs.includes(res.selectedSdg?.id)
        ) {
          let exist = await this.sdgAssessmentRepo.find({
            where: {
              sdg: { id: res.selectedSdg.id },
              assessment: { id: assessment.id },
            },
          });
          if (exist.length === 0) {
            let obj = new SdgAssessment();
            obj.assessment = assessment;
            obj.sdg = res.selectedSdg;
            savedSdgs.push(res.selectedSdg.id);
            selectedSdgs.push(obj);
          } else exists.push(res.selectedSdg.id);
        }
      }
      if (isDraft) {
        const draftFields: any = {
          isDraft,
          lastDraftLocation: type,
        };
        if (type == 'prose') {
          draftFields.processDraftLocation = name;
        } else if (type == 'out') {
          draftFields.outcomeDraftLocation = name;
        }
        await this.assessmentRepo
          .createQueryBuilder()
          .update(Assessment)
          .set(draftFields)
          .where('id = :id', { id: assessment.id })
          .execute();
      }
      for await (let res of results) {
        let ass_question = new CMAssessmentQuestion();
        ass_question.assessment = assessment;
        ass_question.comment = res.comment;
        ass_question.question = res.question;
        if (res.question?.id === undefined) ass_question.question = undefined;
        ass_question.characteristic = res.characteristic;
        if (res.characteristic?.id === undefined)
          ass_question.characteristic = undefined;
        ass_question.sdgIndicator = res.sdgIndicator;
        ass_question.startingSituation = res.startingSituation;
        ass_question.expectedImpact = res.expectedImpact;
        if (res.selectedSdg?.id) ass_question.selectedSdg = res.selectedSdg;
        ass_question.uploadedDocumentPath = res.filePath;
        ass_question.relevance = res.relevance;
        ass_question.adaptationCoBenifit = res.adaptationCoBenifit;
        if (res.assessmentQuestionId)
          ass_question.id = res.assessmentQuestionId;
        if (ass_question.relevance === 0) {
          // A "Not relevant" characteristic carries no answer, justification
          // or evidence. These must be null, not undefined: TypeORM skips
          // undefined columns on update, which left the old justification in
          // place and it kept appearing in the report. The questionId is kept
          // so the row still dedupes per guiding question.
          ass_question.comment = null;
          ass_question.uploadedDocumentPath = null;
        }
        const q_res = await this.repo.save(ass_question);

        if (res.type === 'INDIRECT') {
          let ass_answer = new CMAssessmentAnswer();
          ass_answer.institution = res.institution;
          ass_answer.assessment_question = q_res;
          ass_answer.approach = Approach.INDIRECT;
          _answers.push(ass_answer);
        } else {
          let ass_answer = new CMAssessmentAnswer();
          ass_answer.institution = undefined;
          if (res.answer && res.answer.id !== undefined) {
            ass_answer.answer = res.answer;
            ass_answer.score =
              (res.answer.score_portion * res.answer.weight) / 100;
          }
          if (res.selectedScore && res.selectedScore.value) {
            if (res.isGHG || res.isAdaptation) {
              ass_answer.score = res.selectedScore.value / 6;
            }
            if (res.isSDG) {
              ass_answer.score =
                res.selectedScore.value /
                ((selectedSdgs.length + exists.length) * 3);
            }
          }
          ass_answer.assessment_question = q_res;
          ass_answer.selectedScore = res.selectedScore?.code;
          ass_answer.approach = Approach.DIRECT;
          if (res.assessmentAnswerId) {
            ass_answer.id = res.assessmentAnswerId;
          }

          if (ass_question.relevance !== 0) {
            _answers.push(ass_answer);
          }
        }
      }
      if (selectedSdgs.length > 0) {
        await this.sdgAssessmentRepo.save(selectedSdgs);
      }
      a_ans = await this.assessmentAnswerRepo.save(_answers);
      await this.saveDataRequests(_answers);
      await this.applyProcessRelevance(assessment.id, results);

      if (assessment.assessment_approach === 'DIRECT' && !isDraft) {
        assessment.isDraft = isDraft;
        // Awaited so that saveTcValue below runs after it: this saves the whole
        // assessment as the browser sent it, including stale scores, so it must
        // not land after the fresh tc_value/process_score/outcome_score update.
        await this.assessmentRepo.save(assessment);
        let resultObj = new Results();
        let res = await this.calculateResult(assessment.id);
        let exist = await this.resultsRepo.findOne({
          where: { assessment: { id: assessment.id } },
        });
        if (exist && exist.id) {
          resultObj.id = exist.id;
        }
        resultObj.assessment = assessment;
        resultObj.averageProcess = res.process_score;
        resultObj.averageOutcome = res.outcome_score?.outcome_score;
        await this.resultsRepo.save(resultObj);

        await this.saveTcValue(assessment.id, res);
      }
      if (expectedGHGMitigation !== undefined) {
        let cm_detail =
          await this.assessmentCMDetailService.getAssessmentCMDetailByAssessmentId(
            assessment.id,
          );
        if (cm_detail) {
          await this.assessmentCMDetailService.updateExpectedGhgMitigation(
            cm_detail.id,
            expectedGHGMitigation,
          );
        }
      }
      return a_ans;
    } catch (error) {
      this.logger.error(
        `saveResult failed (assessmentId=${assessment?.id}, isDraft=${isDraft}, type=${type}, name=${name})`,
        error instanceof Error ? error.stack : String(error),
      );
      if (error instanceof HttpException && error.getStatus() < 500) {
        throw error;
      }
      // Generic message only: the underlying error (e.g. a TypeORM
      // QueryFailedError) carries the SQL and its parameters, which include
      // the user's answers, and must not be sent to the client.
      throw new InternalServerErrorException(
        'Failed to save the assessment result',
        { cause: error },
      );
    }
  }

  /**
   * Relevance belongs to a process characteristic, but it is stored on every
   * guiding-question row of that characteristic, and the form's autosave only
   * updates one of them. Apply the submitted relevance to all of the
   * characteristic's rows. For "Not relevant" (0), also clear their
   * justification and evidence and delete their answers, so nothing left over
   * from an earlier "Relevant" stage reaches the scores or the report.
   * Answers referenced by a data request (indirect approach) are kept: the
   * foreign key forbids deleting them, and the report ignores them for
   * "Not relevant" characteristics anyway.
   */
  private async applyProcessRelevance(
    assessmentId: number,
    results: CMResultDto[],
  ) {
    const relevanceByCharacteristic = collectProcessRelevance(results);

    for (const [characteristicId, relevance] of relevanceByCharacteristic) {
      const rows = await this.assessmentQuestionRepo.find({
        select: { id: true },
        where: {
          assessment: { id: assessmentId },
          characteristic: { id: characteristicId },
        },
      });
      const questionIds = rows.map((r) => r.id);
      if (questionIds.length === 0) continue;

      await this.assessmentQuestionRepo.update(
        { id: In(questionIds) },
        relevance === NOT_RELEVANT
          ? { relevance, comment: null, uploadedDocumentPath: null }
          : { relevance },
      );

      if (relevance !== NOT_RELEVANT) continue;

      const answers = await this.assessmentAnswerRepo.find({
        select: { id: true },
        where: { assessment_question: { id: In(questionIds) } },
      });
      const answerIds = answers.map((a) => a.id);
      if (answerIds.length === 0) continue;

      const requested = await this.parameterRequestRepo.find({
        select: { id: true, cmAssessmentAnswer: { id: true } },
        relations: { cmAssessmentAnswer: true },
        loadEagerRelations: false,
        where: { cmAssessmentAnswer: { id: In(answerIds) } },
      });
      const protectedIds = new Set(
        requested.map((r) => r.cmAssessmentAnswer?.id),
      );
      const deletable = answerIds.filter((id) => !protectedIds.has(id));
      if (deletable.length > 0) {
        await this.assessmentAnswerRepo.delete({ id: In(deletable) });
      }
    }
  }

  async calculateResult(assessmentId: number): Promise<CMScoreDto> {
    let response: CMScoreDto = new CMScoreDto();
    let cmAssessmentQuestions_process = await this.assessmentQuestionRepo
      .createQueryBuilder('aq')
      .innerJoin(
        'aq.assessment',
        'assessment',
        'assessment.id = aq.assessmentId',
      )
      .innerJoinAndSelect(
        'aq.characteristic',
        'characteristic',
        'characteristic.id = aq.characteristicId',
      )
      .innerJoinAndSelect(
        'characteristic.category',
        'category',
        'category.id = characteristic.category_id',
      )
      .leftJoinAndMapMany(
        'aq.assessmentAnswers',
        CMAssessmentAnswer,
        'assessmentAnswers',
        'assessmentAnswers.assessmentQuestionId = aq.id',
      )
      .leftJoinAndMapOne(
        'assessmentAnswers.answer',
        CMAnswer,
        'answer',
        'answer.id = assessmentAnswers.answerId',
      )
      .leftJoinAndMapOne(
        'answer.question',
        CMQuestion,
        'question',
        'question.id = answer.questionId',
      )
      .where('assessment.id = :id and category.type = "process"', {
        id: assessmentId,
      })
      .andWhere((qb) => {
        const subQuery = qb
          .subQuery()
          .select('MAX(aq2.id)')
          .from(CMAssessmentQuestion, 'aq2')
          // Null-safe (<=>): rows saved as "Not relevant" before any guiding
          // question was answered have questionId NULL, and `NULL = NULL`
          // never matches, so their characteristic vanished from scores and
          // the report. Scoped per characteristic so those rows dedupe per
          // characteristic instead of across all of them.
          .where('aq2.questionId <=> aq.questionId')
          .andWhere('aq2.characteristicId = aq.characteristicId')
          .andWhere('aq2.assessmentId = :id')
          .getQuery();
        return `aq.id = ${subQuery}`;
      })
      .getMany();

    let cmAssessmentQuestions_outcome = await this.assessmentQuestionRepo
      .createQueryBuilder('aq')
      .innerJoin(
        'aq.assessment',
        'assessment',
        'assessment.id = aq.assessmentId',
      )
      .leftJoinAndSelect(
        'aq.selectedSdg',
        'selectedSdg',
        'aq.selectedSdgId = selectedSdg.id',
      )
      .innerJoinAndSelect(
        'aq.characteristic',
        'characteristic',
        'characteristic.id = aq.characteristicId',
      )
      .innerJoinAndSelect(
        'characteristic.category',
        'category',
        'category.id = characteristic.category_id',
      )
      .leftJoinAndMapMany(
        'aq.assessmentAnswers',
        CMAssessmentAnswer,
        'assessmentAnswers',
        'assessmentAnswers.assessmentQuestionId = aq.id',
      )
      .where('assessment.id = :id and category.type = "outcome"', {
        id: assessmentId,
      })
      .getMany();

    if (cmAssessmentQuestions_process.length > 0) {
      response.process_score = await this.calculateProcessResult(
        cmAssessmentQuestions_process,
      );
    } else {
      response.message += 'No questions found for process. ';
    }

    if (cmAssessmentQuestions_outcome.length > 0) {
      response.outcome_score = await this.calculateOutcomeResult(
        cmAssessmentQuestions_outcome,
        assessmentId,
      );
    } else {
      response.message += 'No questions found for outcome. ';
    }

    return response;
  }

  async calculateProcessResult(questions: CMAssessmentQuestion[]) {
    let categories = questions.map((q) => q.characteristic.category);
    let uniqueCats = [
      ...new Map(categories.map((item) => [item['code'], item])).values(),
    ];
    let catData = [];

    for (let cat of uniqueCats) {
      let qs = questions.filter(
        (o) => o.characteristic.category.code === cat.code,
      );
      const relevanceByCode = this.characteristicRelevanceByCode(qs);
      qs = this.removeNullAssessmentQuestions(qs, relevanceByCode);
      let chs = this.group(qs, 'characteristic', 'code');
      let ch_data = Object.keys(chs).map((ch) => {
        const chQuestions = chs[ch];
        const first = chQuestions[0];
        const relevance = relevanceByCode.get(ch) ?? +first.relevance;

        let score: number | null = relevance === 0 ? null : 0;

        const questions: QuestionData[] = chQuestions.map((q) => {
          const answer = q.assessmentAnswers[0]?.answer;
          return {
            weight: answer?.weight,
            score: answer?.score_portion,
          };
        });

        if (score !== null) {
          const divisor = relevance === 1 ? 200 : 100;
          score = questions.reduce((sum, o) => {
            return +o.score && +o.weight
              ? sum + (+o.score * +o.weight) / divisor
              : sum;
          }, 0);
        }

        return Object.assign(new CharacteristicProcessData(), {
          code: first.characteristic.code,
          relevance,
          weight: first.characteristic.cm_weight,
          ch_score: score,
        });
      });

      const relevantChs = ch_data.filter((ch) => ch.ch_score !== null);
      const effectiveWeight = (ch: CharacteristicProcessData) =>
        +ch.relevance === 1 ? ch.weight / 2 : ch.weight;

      const totalRelevantWeight = relevantChs.reduce(
        (sum, ch) => sum + effectiveWeight(ch),
        0,
      );

      let cat_score: number | null = null;
      if (relevantChs.length > 0 && totalRelevantWeight > 0) {
        cat_score = relevantChs.reduce(
          (sum, ch) =>
            sum + (ch.ch_score * effectiveWeight(ch)) / totalRelevantWeight,
          0,
        );
      }

      catData.push({
        name: cat.name,
        cat_score: cat_score,
        weight: cat.cm_weight,
      });
    }

    const process_score_weight = catData.reduce(
      (sum, cat) => (cat.cat_score !== null ? sum + cat.weight : sum),
      0,
    );

    let process_score = null;
    process_score = catData.reduce(
      (sum, cat) =>
        cat.cat_score !== null
          ? sum + (cat.cat_score * cat.weight) / process_score_weight
          : sum,
      0,
    );
    return floorToHalfOrNull(process_score);
  }

  async calculateOutcomeResult(
    questions: CMAssessmentQuestion[],
    assessementId: number,
  ) {
    // Guard against duplicate assessment-question rows for the same
    // (characteristic, SDG). The process query dedupes via MAX(aq.id) and the
    // results display path dedupes by characteristic+SDG (keeping the row with
    // a justification comment), but this outcome averaging historically ran
    // over every row. Stale/blank duplicates then leak into the average and
    // drag category scores down, so the aggregated Scale/Sustained scores no
    // longer match the per-characteristic scores shown to users. Mirror the
    // display-path dedup here: keep one authoritative row per key, preferring a
    // row that carries a comment, then the most recently created id.
    const authoritativeByKey = new Map<string, CMAssessmentQuestion>();
    for (const q of questions) {
      const key = `${q.characteristic?.id}_${q.selectedSdg?.id ?? 'none'}`;
      const existing = authoritativeByKey.get(key);
      if (!existing) {
        authoritativeByKey.set(key, q);
        continue;
      }
      const existingHasComment = existing.comment != null;
      const currentHasComment = q.comment != null;
      if (currentHasComment !== existingHasComment) {
        if (currentHasComment) authoritativeByKey.set(key, q);
      } else if (q.id > existing.id) {
        authoritativeByKey.set(key, q);
      }
    }
    questions = [...authoritativeByKey.values()];

    let categories = [
      ...new Set(questions.map((q) => q.characteristic.category.code)),
    ];
    let sdgs = await this.getSelectedSDGs(assessementId);
    const uniqueSdgNamesSet = [
      ...new Set(sdgs.map((assessment) => assessment.sdg.name)),
    ];
    let obj = {};
    let sdgs_score = {};
    let valid_sdg_score_count = {};
    for (let cat of categories) {
      let selected_sdg_count = 0;
      let qs = questions.filter((o) => o.characteristic.category.code === cat);
      let score: number;
      if (qs.every((q) => +q.assessmentAnswers[0]?.selectedScore === -99)) {
        score = null;
        if (cat === 'SCALE_SD' || cat === 'SUSTAINED_SD') {
          qs.forEach((object) => {
            sdgs_score[object.selectedSdg?.id] = null;
          });
        }
      } else {
        if (cat === 'SCALE_SD' || cat === 'SUSTAINED_SD') {
          selected_sdg_count =
            uniqueSdgNamesSet.length === 0 ? 1 : uniqueSdgNamesSet.length;
          score = qs.reduce((accumulator, object) => {
            let _score = +object.assessmentAnswers[0]?.selectedScore;
            const contribution = _score === -99 ? 0 : _score;
            const sdgId = object.selectedSdg?.id;
            // Use existence, not truthiness: a running total of 0 is a valid
            // accumulated value. The previous `if (sdgs_score[id])` check
            // treated 0 as "unset" and overwrote instead of adding, so any
            // SDG whose scores summed through 0 lost earlier contributions.
            const previous = sdgs_score[sdgId];
            sdgs_score[sdgId] =
              (typeof previous === 'number' ? previous : 0) + contribution;
            return accumulator + contribution;
          }, 0);
          qs.forEach((o) => {
            if (+o.assessmentAnswers[0]?.selectedScore !== -99) {
              if (valid_sdg_score_count[o.selectedSdg?.id])
                valid_sdg_score_count[o.selectedSdg?.id] += 1;
              else valid_sdg_score_count[o.selectedSdg?.id] = 1;
            }
          });
          let valid_scores_sdg = qs.reduce(
            (total, x) =>
              +x.assessmentAnswers[0]?.selectedScore !== -99
                ? total + 1
                : total,
            0,
          );
          score = score / valid_scores_sdg;
        } else {
          score = qs.reduce((accumulator, object) => {
            let score =
              +object.assessmentAnswers[0]?.selectedScore === -99
                ? 0
                : +object.assessmentAnswers[0]?.selectedScore;
            return accumulator + score;
          }, 0);
          let valid_scores = qs.reduce(
            (total, x) =>
              +x.assessmentAnswers[0]?.selectedScore !== -99
                ? total + 1
                : total,
            0,
          );
          score = score / valid_scores;
        }
      }
      obj[cat] = {
        score: score,
        weight: qs[0].characteristic.category.cm_weight,
      };
    }

    for (let key of Object.keys(sdgs_score)) {
      sdgs_score[key] =
        sdgs_score[key] === null
          ? null
          : floorToHalf(sdgs_score[key] / valid_sdg_score_count[key]);
    }

    let ghg_score = null;
    let sdg_score = null;
    let adaptation_score = null;
    let scale_ghg_score = null;
    let scale_sdg_score = null;
    let scale_adaptation_score = null;
    let sustained_ghg_score = null;
    let sustained_sdg_score = null;
    let sustained_adaptation_score = null;
    let outcome_score = null;

    let outcomeComponents: { score: number; weight: number }[] = [];

    const scaleGhgQuestions = questions.filter(
      (q) => q.characteristic.category.code === 'SCALE_GHG',
    );
    const scaleGhgScores = scaleGhgQuestions.map(
      (q) => +q.assessmentAnswers[0]?.selectedScore,
    );
    const sdg13ScaleScore = averageValidOutcomeScores(
      questions
        .filter(
          (q) =>
            q.characteristic.category.code === 'SCALE_SD' &&
            q.selectedSdg?.number === SDG_CLIMATE_ACTION_NUMBER,
        )
        .map((q) => +q.assessmentAnswers[0]?.selectedScore),
    );
    const sustainedGhgQuestions = questions.filter(
      (q) => q.characteristic.category.code === 'SUSTAINED_GHG',
    );
    const sustainedGhgScores = sustainedGhgQuestions.map(
      (q) => +q.assessmentAnswers[0]?.selectedScore,
    );
    const sdg13SustainedScore = averageValidOutcomeScores(
      questions
        .filter(
          (q) =>
            q.characteristic.category.code === 'SUSTAINED_SD' &&
            q.selectedSdg?.number === SDG_CLIMATE_ACTION_NUMBER,
        )
        .map((q) => +q.assessmentAnswers[0]?.selectedScore),
    );

    if (obj['SCALE_GHG']) {
      scale_ghg_score = obj['SCALE_GHG'].score;
      if (
        shouldFallbackGhgScaleToSdg13(
          scaleGhgScores,
          scale_ghg_score,
          sdg13ScaleScore,
        )
      ) {
        scale_ghg_score = sdg13ScaleScore;
      }
      sustained_ghg_score = obj['SUSTAINED_GHG']?.score;
      if (
        shouldFallbackGhgSustainedToSdg13(
          sustainedGhgScores,
          sustained_ghg_score,
          sdg13SustainedScore,
        )
      ) {
        sustained_ghg_score = sdg13SustainedScore;
      }
      ghg_score = averageRelevantScores([
        scale_ghg_score,
        sustained_ghg_score,
      ]);
      if (ghg_score !== null) {
        outcomeComponents.push({
          score: ghg_score,
          weight: obj['SCALE_GHG'].weight,
        });
      }
    }
    if (obj['SCALE_SD']) {
      scale_sdg_score = obj['SCALE_SD'].score;
      sustained_sdg_score = obj['SUSTAINED_SD']?.score;
      sdg_score = averageRelevantScores([
        scale_sdg_score,
        sustained_sdg_score,
      ]);
      if (sdg_score !== null) {
        outcomeComponents.push({
          score: sdg_score,
          weight: obj['SCALE_SD'].weight,
        });
      }
    }
    if (obj['SCALE_ADAPTATION']) {
      scale_adaptation_score = obj['SCALE_ADAPTATION'].score;
      sustained_adaptation_score = obj['SUSTAINED_ADAPTATION']?.score;
      adaptation_score = averageRelevantScores([
        scale_adaptation_score,
        sustained_adaptation_score,
      ]);
      if (adaptation_score !== null) {
        outcomeComponents.push({
          score: adaptation_score,
          weight: obj['SCALE_ADAPTATION']?.weight,
        });
      }
    }

    if (outcomeComponents.length > 0) {
      let totalRelevantWeight = outcomeComponents.reduce(
        (sum, c) => sum + c.weight,
        0,
      );
      outcome_score = 0;
      for (let comp of outcomeComponents) {
        outcome_score += (comp.score * comp.weight) / totalRelevantWeight;
      }
    }

    return {
      ghg_score: floorToHalfOrNull(ghg_score),
      sdg_score: floorToHalfOrNull(sdg_score),
      adaptation_score: floorToHalfOrNull(adaptation_score),
      outcome_score: floorToHalfOrNull(outcome_score),
      scale_ghg_score: floorToHalfOrNull(scale_ghg_score),
      sustained_ghg_score: floorToHalfOrNull(sustained_ghg_score),
      scale_sdg_score: floorToHalfOrNull(scale_sdg_score),
      sustained_sdg_score: floorToHalfOrNull(sustained_sdg_score),
      scale_adaptation_score: floorToHalfOrNull(scale_adaptation_score),
      sustained_adaptation_score: floorToHalfOrNull(sustained_adaptation_score),
      sdgs_score: sdgs_score,
    };
  }

  async getResults(assessmentId: number) {
    let result = [];
    let processData: { technology: any[]; incentives: any[]; norms: any[] } = {
      technology: [],
      incentives: [],
      norms: [],
    };
    let outcomeData: {
      scale_GHGs: any[];
      sustained_GHGs: any[];
      scale_SDs: any[];
      sustained_SDs: any[];
      scale_adaptation: any[];
      sustained_adaptation: any[];
    } = {
      scale_GHGs: [],
      sustained_GHGs: [],
      scale_SDs: [],
      sustained_SDs: [],
      scale_adaptation: [],
      sustained_adaptation: [],
    };

    let questions = await this.assessmentQuestionRepo
      .createQueryBuilder('aq')
      .innerJoin(
        'aq.assessment',
        'assessment',
        'assessment.id = aq.assessmentId',
      )
      .where('assessment.id = :id', { id: assessmentId })
      .getMany();

    if (questions.length > 0) {
      let qIds: number[] = questions.map((q) => q.id);
      let answers = await this.assessmentAnswerRepo
        .createQueryBuilder('ans')
        .innerJoinAndSelect(
          'ans.assessment_question',
          'question',
          'question.id = ans.assessmentQuestionId',
        )
        .leftJoinAndSelect(
          'question.selectedSdg',
          'sdg',
          'question.selectedSdgId = sdg.id',
        )
        .leftJoinAndMapOne(
          'ans.answer',
          CMAnswer,
          'answer',
          'answer.id = ans.answerId',
        )
        .leftJoinAndMapOne(
          'question.question',
          CMQuestion,
          'cmquestion',
          'cmquestion.id = question.questionId',
        )
        .leftJoinAndMapOne(
          'question.characteristic',
          Characteristics,
          'characteristic',
          'characteristic.id = question.characteristicId',
        )
        .leftJoinAndMapOne(
          'characteristic.category',
          Category,
          'category',
          'category.id = characteristic.category_id',
        )
        .leftJoinAndMapOne(
          'cmquestion.criteria',
          Criteria,
          'criteria',
          'criteria.id = cmquestion.criteriaId',
        )
        .leftJoinAndMapOne(
          'criteria.section',
          Section,
          'section',
          'section.id = criteria.sectionId',
        )
        .where('question.id In (:id)', { id: qIds })
        .getMany();

      let answers2 = await this.assessmentAnswerRepo
        .createQueryBuilder('ans')
        .innerJoinAndSelect(
          'ans.assessment_question',
          'question',
          'question.id = ans.assessmentQuestionId',
        )
        .innerJoinAndSelect('ans.answer', 'answer', 'answer.id = ans.answerId')
        .innerJoinAndSelect(
          'question.question',
          'cmquestion',
          'cmquestion.id = question.questionId',
        )
        .innerJoinAndSelect(
          'cmquestion.criteria',
          'criteria',
          'criteria.id = cmquestion.criteriaId',
        )
        .innerJoinAndSelect(
          'criteria.section',
          'section',
          'section.id = criteria.sectionId',
        )
        .where('question.id In (:id)', { id: qIds })
        .getMany();
      let criteria = [];
      let sdgs = [];

      let added_chs: string[] = [];
      let uniqueAnswers = [];
      for (let answ of answers) {
        let chId = answ.assessment_question?.characteristic?.id;
        let sdgId = answ.assessment_question?.selectedSdg?.id;
        let compositeKey = `${chId}_${sdgId ?? 'none'}`;
        if (
          !added_chs.includes(compositeKey) &&
          answ.assessment_question.comment !== null &&
          answ.assessment_question.comment !== undefined
        ) {
          uniqueAnswers.push(answ);
          added_chs.push(compositeKey);
        }
      }

      for await (let ans of uniqueAnswers) {
        let obj = new OutcomeResult();
        obj.characteristic = ans.assessment_question?.characteristic?.name;
        obj.ch_code = ans.assessment_question?.characteristic?.code;
        obj.question = ans?.assessment_question?.question?.label;
        obj.score = ans?.answer?.label;
        obj.justification = ans?.assessment_question?.comment;
        obj.document = ans?.assessment_question?.uploadedDocumentPath;
        obj.category = ans?.assessment_question?.characteristic?.category;
        obj.SDG =
          'SDG ' +
          ans?.assessment_question?.selectedSdg?.number +
          ' - ' +
          ans?.assessment_question?.selectedSdg?.name;
        obj.outcome_score = ans?.selectedScore;
        obj.weight =
          ans.assessment_question?.characteristic?.category.cm_weight;
        obj.starting_situation = ans?.assessment_question?.startingSituation;
        obj.expected_impact = ans?.assessment_question?.expectedImpact;
        obj.SDG_indicator = ans?.assessment_question?.sdgIndicator;
        obj.adaptation = ans?.assessment_question?.adaptationCoBenifit;
        if (ans?.assessment_question?.selectedSdg)
          sdgs.push(ans?.assessment_question?.selectedSdg);

        if (
          obj?.category?.code == 'SCALE_GHG' &&
          obj.justification !== undefined &&
          obj.justification !== null
        ) {
          outcomeData.scale_GHGs.push(obj);
        } else if (
          obj?.category?.code == 'SUSTAINED_GHG' &&
          obj.justification !== undefined &&
          obj.justification !== null
        ) {
          outcomeData.sustained_GHGs.push(obj);
        } else if (
          obj?.category?.code == 'SCALE_SD' &&
          obj.justification !== undefined &&
          obj.justification !== null
        ) {
          outcomeData.scale_SDs.push(obj);
        } else if (
          obj?.category?.code == 'SUSTAINED_SD' &&
          obj.justification !== undefined &&
          obj.justification !== null
        ) {
          outcomeData.sustained_SDs.push(obj);
        } else if (
          obj?.category?.code === 'SUSTAINED_ADAPTATION' &&
          obj.justification !== undefined &&
          obj.justification !== null
        ) {
          outcomeData.sustained_adaptation.push(obj);
        } else if (
          obj?.category?.code === 'SCALE_ADAPTATION' &&
          obj.justification !== undefined &&
          obj.justification !== null
        ) {
          outcomeData.scale_adaptation.push(obj);
        }
      }
      // One row per precondition question. Historical duplicate
      // cm_assessment_question rows exist for some questions; the edit form
      // shows/updates the most recently edited one (see
      // getAssessmentQuestionsByAssessmentId ordering), so the report must
      // pick that same row. Previously a Map kept whichever duplicate came
      // last in unordered SQL results, so the report could show a stale row
      // (e.g. "No justification was provided") while the form showed the
      // saved justification.
      answers2 = [
        ...answers2
          .reduce((byCode, item) => {
            const code = item.assessment_question.question.code;
            const existing = byCode.get(code);
            if (!existing || this.isNewerAssessmentRow(item, existing)) {
              byCode.set(code, item);
            }
            return byCode;
          }, new Map<string, CMAssessmentAnswer>())
          .values(),
      ];

      let criterias = this.checkPreConditions(answers2);

      answers2.forEach((ans) => {
        let obj = {
          section: ans?.assessment_question?.question?.criteria?.section?.name,
          criteria: ans?.assessment_question?.question?.criteria?.name,
          question: ans.assessment_question?.question,
          answer: ans?.answer?.label,
          comment: ans.assessment_question.comment,
          document: ans?.assessment_question?.uploadedDocumentPath,
          satisfied: criterias[ans?.assessment_question?.question?.criteria.id],
          isPassing: ans?.answer?.isPassing,
          relatedQuestions: ans?.assessment_question?.question
            ?.related_questions
            ? JSON.parse(ans?.assessment_question?.question?.related_questions)
            : [],
          short_label: ans?.assessment_question?.question.short_label,
        };
        criteria.push(ans?.assessment_question?.question?.criteria?.name);
        result.push(obj);
      });

      let result_final = [];
      result.forEach((res) => {
        let obj = {};
        let docs = [];
        let isPassing = true;
        if (res.short_label) {
          obj['section'] = res.section;
          obj['criteria'] = res.criteria;
          obj['satisfied'] = res.satisfied;
          obj['short_label'] = res.short_label;
          obj['code'] = res.question.code;
        }
        if (res.relatedQuestions.length > 0 && res.short_label) {
          res.relatedQuestions?.map((q) => {
            let question = result.find((o) => o.question.code === q);
            if (question) {
              if (isPassing) isPassing = question.isPassing;
              if (question.document) docs.push(question.document);
            }
          });
          obj['isPassing'] = isPassing;
          obj['document'] = docs;
          obj['hasEvidence'] = docs.length > 0 ? 'Yes' : 'No';
        } else if (res.short_label) {
          obj['isPassing'] = res.isPassing;
          if (res.document) docs.push(res.document);
          obj['document'] = docs;
          obj['hasEvidence'] = docs.length > 0 ? 'Yes' : 'No';
        }
        if (obj['section']) result_final.push(obj);
      });

      result_final.sort((a, b) => b.code - a.code);

      result_final = this.group(result_final, 'section');

      outcomeData.scale_GHGs.sort((a, b) =>
        a.characteristic.localeCompare(b.characteristic),
      );
      outcomeData.scale_SDs.sort((a, b) =>
        a.characteristic.localeCompare(b.characteristic),
      );
      outcomeData.scale_adaptation.sort((a, b) =>
        a.characteristic.localeCompare(b.characteristic),
      );
      outcomeData.sustained_GHGs.sort((a, b) =>
        a.characteristic.localeCompare(b.characteristic),
      );
      outcomeData.sustained_SDs.sort((a, b) =>
        a.characteristic.localeCompare(b.characteristic),
      );
      outcomeData.sustained_adaptation.sort((a, b) =>
        a.characteristic.localeCompare(b.characteristic),
      );

      return {
        questions: result,
        result: result_final,
        criteria: criteria,
        processData: await this.getProcessData(assessmentId),
        outComeData: outcomeData,
        sdgs: [...new Map(sdgs.map((item) => [item['id'], item])).values()],
      };
    }
  }

  /** Most recently edited question row wins; ties fall back to higher ids. */
  private isNewerAssessmentRow(
    a: CMAssessmentAnswer,
    b: CMAssessmentAnswer,
  ): boolean {
    const aEdited = a.assessment_question?.editedOn
      ? new Date(a.assessment_question.editedOn).getTime()
      : 0;
    const bEdited = b.assessment_question?.editedOn
      ? new Date(b.assessment_question.editedOn).getTime()
      : 0;
    if (aEdited !== bEdited) return aEdited > bEdited;
    const aqDiff =
      (a.assessment_question?.id ?? 0) - (b.assessment_question?.id ?? 0);
    if (aqDiff !== 0) return aqDiff > 0;
    return (a.id ?? 0) > (b.id ?? 0);
  }

  checkPreConditions(assessmentAnswers: CMAssessmentAnswer[]) {
    let criterias = {};
    assessmentAnswers.forEach((ans) => {
      if (
        criterias[ans.assessment_question.question.criteria.id] !== undefined
      ) {
        if (criterias[ans.assessment_question.question.criteria.id]) {
          criterias[ans.assessment_question.question.criteria.id] =
            ans.answer.isPassing;
        }
      } else {
        criterias[ans.assessment_question.question.criteria.id] =
          ans.answer.isPassing;
      }
    });
    return criterias;
  }

  /**
   * Relevance per process characteristic code, taken from the characteristic's
   * most recently edited row: the same row the CM form shows. Must be computed
   * before removeNullAssessmentQuestions drops unanswered rows.
   */
  characteristicRelevanceByCode(
    assessmentquestions: CMAssessmentQuestion[],
  ): Map<string, number> {
    const rowsByCode = new Map<string, CMAssessmentQuestion[]>();
    for (const q of assessmentquestions) {
      const code = q.characteristic?.code;
      if (!code) continue;
      if (!rowsByCode.has(code)) rowsByCode.set(code, []);
      rowsByCode.get(code).push(q);
    }
    const relevanceByCode = new Map<string, number>();
    for (const [code, rows] of rowsByCode) {
      const relevance = latestRelevance(rows);
      if (relevance !== undefined) relevanceByCode.set(code, relevance);
    }
    return relevanceByCode;
  }

  removeNullAssessmentQuestions(
    assessmentquestions: CMAssessmentQuestion[],
    relevanceByCode?: Map<string, number>,
  ) {
    let AssessQ: CMAssessmentQuestion[] = [];
    assessmentquestions.map((q) => {
      if (
        [
          'SOCIAL_NORMS',
          'BEHAVIOUR',
          'AWARENESS',
          'INSTITUTIONAL_AND_REGULATORY',
          'DISINCENTIVES',
          'ECONOMIC_NON_ECONOMIC',
          'BENIFICIARIES',
          'COALITION_OF_ADVOCATES',
          'ENTREPRENEURS',
          'SCALE_UP',
          'ADOPTION',
          'R_&_D',
        ].includes(q.characteristic.code)
      ) {
        if (q.assessmentAnswers[0]?.answer?.id !== undefined) {
          AssessQ.push(q);
        } else if (
          q.assessmentAnswers[0]?.answer?.id === undefined &&
          (relevanceByCode?.get(q.characteristic.code) ?? q.relevance) ===
            NOT_RELEVANT
        ) {
          AssessQ.push(q);
        }
      } else {
        AssessQ.push(q);
      }
    });
    return AssessQ;
  }

  async getProcessData(assessmentId: number) {
    let cmAssessmentQuestions = await this.assessmentQuestionRepo
      .createQueryBuilder('aq')
      .innerJoin(
        'aq.assessment',
        'assessment',
        'assessment.id = aq.assessmentId',
      )
      .innerJoinAndSelect(
        'aq.characteristic',
        'characteristic',
        'characteristic.id = aq.characteristicId',
      )
      .innerJoinAndSelect(
        'characteristic.category',
        'category',
        'category.id = characteristic.category_id',
      )
      .leftJoinAndMapMany(
        'aq.assessmentAnswers',
        CMAssessmentAnswer,
        'assessmentAnswers',
        'assessmentAnswers.assessmentQuestionId = aq.id',
      )
      .leftJoinAndMapOne(
        'assessmentAnswers.answer',
        CMAnswer,
        'answer',
        'answer.id = assessmentAnswers.answerId',
      )
      .leftJoinAndMapOne(
        'answer.question',
        CMQuestion,
        'question',
        'question.id = answer.questionId',
      )
      .where('assessment.id = :id and category.type = "process"', {
        id: assessmentId,
      })
      .andWhere((qb) => {
        const subQuery = qb
          .subQuery()
          .select('MAX(aq2.id)')
          .from(CMAssessmentQuestion, 'aq2')
          // Null-safe (<=>): rows saved as "Not relevant" before any guiding
          // question was answered have questionId NULL, and `NULL = NULL`
          // never matches, so their characteristic vanished from scores and
          // the report. Scoped per characteristic so those rows dedupe per
          // characteristic instead of across all of them.
          .where('aq2.questionId <=> aq.questionId')
          .andWhere('aq2.characteristicId = aq.characteristicId')
          .andWhere('aq2.assessmentId = :id')
          .getQuery();
        return `aq.id = ${subQuery}`;
      })
      .getMany();

    let categories = cmAssessmentQuestions.map(
      (q) => q.characteristic.category,
    );

    let uniqueCats = [
      ...new Map(categories.map((item) => [item['code'], item])).values(),
    ];
    let data = [];
    let maxLength = 0;

    for (let cat of uniqueCats) {
      let qs = cmAssessmentQuestions.filter(
        (o) => o.characteristic.category.code === cat.code,
      );
      const relevanceByCode = this.characteristicRelevanceByCode(qs);
      qs = this.removeNullAssessmentQuestions(qs, relevanceByCode);
      let chs = this.group(qs, 'characteristic', 'code');
      let ch_data = Object.keys(chs).map((ch) => {
        const first = chs[ch][0];
        const relevance = relevanceByCode.get(ch) ?? +first.relevance;

        // A "Not relevant" characteristic has no guiding-question answers,
        // justification or evidence. Older saves left those on the rows, so
        // drop them here rather than print stale text in the report.
        const chQuestions: any[] = relevance === NOT_RELEVANT ? [] : chs[ch];
        if (chQuestions.length > maxLength) {
          maxLength = chQuestions.length;
        }

        let score: number | null = relevance === NOT_RELEVANT ? null : 0;

        const questions: QuestionData[] = chQuestions.map((q) => {
          const answer = q.assessmentAnswers[0]?.answer;
          const o = new QuestionData();
          o.question = answer?.question.label;
          o.justification = q.comment;
          o.weight = answer?.weight;
          o.score = answer?.score_portion;
          o.label = answer?.label;
          o.document = q.uploadedDocumentPath;
          return o;
        });

        if (score !== null) {
          const divisor = relevance === 1 ? 200 : 100;
          score = questions.reduce((sum, o) => {
            return +o.score && +o.weight
              ? sum + (+o.score * +o.weight) / divisor
              : sum;
          }, 0);
        }

        const rawChScore = score;

        return Object.assign(new CharacteristicProcessData(), {
          name: first.characteristic.name,
          code: first.characteristic.code,
          relevance,
          weight: first.characteristic.cm_weight,
          questions,
          raw_questions: [...questions],
          ch_score: rawChScore === null ? null : floorToHalf(rawChScore),
          rawChScore,
        });
      });

      const relevantChs = ch_data.filter((ch) => ch.rawChScore !== null);
      const effectiveWeight = (ch: CharacteristicProcessData) =>
        +ch.relevance === 1 ? ch.weight / 2 : ch.weight;

      const totalRelevantWeight = relevantChs.reduce(
        (sum, ch) => sum + effectiveWeight(ch),
        0,
      );

      let cat_score: number | null = null;
      if (relevantChs.length > 0 && totalRelevantWeight > 0) {
        const temp_score = relevantChs.reduce(
          (sum, ch) =>
            sum +
            (ch.rawChScore * effectiveWeight(ch)) / totalRelevantWeight,
          0,
        );
        cat_score = floorToHalf(temp_score);
      }

      data.push({
        name: cat.name,
        characteristic: ch_data,
        cat_score: cat_score,
        weight: cat.cm_weight,
      });
    }

    data = data.map((_data) => {
      let chs = _data.characteristic.map((ch) => {
        while (ch.questions.length < maxLength) {
          ch.questions.push(new QuestionData());
        }
        return ch;
      });
      return {
        name: _data.name,
        characteristic: chs,
        cat_score: _data.cat_score,
        weight: _data.weight,
      };
    });

    let guiding_questions = [];

    for (let i = 0; i < maxLength; i++) {
      let obj = {};
      data.map((_data) => {
        _data.characteristic.map((ch) => {
          obj[ch.name + ' question'] = ch.questions[i].question;
          obj[ch.name + ' weight'] = ch.questions[i].weight;
          obj[ch.name + ' score'] = ch.questions[i].score;
        });
      });
      guiding_questions.push(obj);
    }

    let response = {
      data: data,
      guidingQuestions: guiding_questions,
    };
    return response;
  }

  group(list: any[], prop: string | number, prop2?: string | number) {
    if (prop2) {
      return list.reduce(
        (groups, item) => ({
          ...groups,
          [item[prop][prop2]]: [...(groups[item[prop][prop2]] || []), item],
        }),
        {},
      );
    } else {
      return list.reduce(
        (groups, item) => ({
          ...groups,
          [item[prop]]: [...(groups[item[prop]] || []), item],
        }),
        {},
      );
    }
  }

  async saveTcValue(assessmentId: number, result: CMScoreDto) {
    const questionCount = await this.assessmentQuestionRepo
      .createQueryBuilder('aq')
      .innerJoin(
        'aq.assessment',
        'assessment',
        'assessment.id = aq.assessmentId',
      )
      .where('assessment.id = :id', { id: assessmentId })
      .getCount();
    if (questionCount > 0) {
      let score =
        (result.process_score + result.outcome_score?.outcome_score) / 2;
      let update_score = {};
      if (result.process_score) {
        update_score = {
          tc_value: score,
          process_score: result.process_score,
          outcome_score: result.outcome_score?.outcome_score,
        };
      }

      if (update_score['tc_value']) {
        await this.assessmentRepo
          .createQueryBuilder()
          .update(Assessment)
          .set({
            tc_value: score,
            process_score: result.process_score,
            outcome_score: result.outcome_score?.outcome_score,
          })
          .where('id = :id', { id: assessmentId })
          .execute();
      }
    }
  }

  async saveDataRequests(answers: CMAssessmentAnswer[]) {
    let requests = [];
    answers.forEach((ans) => {
      if (ans.institution !== undefined) {
        let request = new ParameterRequest();
        request.tool = Tool.CM_tool;
        request.cmAssessmentAnswer = ans;

        requests.push(request);
      }
    });

    await this.parameterRequestRepo.save(requests);
  }

  async getDashboardData(
    options: IPaginationOptions,
    intervention_ids?: number[],
  ): Promise<any> {
    try {
      if (intervention_ids && !Array.isArray(intervention_ids)) {
        intervention_ids = [intervention_ids];
      }
      let user = this.userService.currentUser();
      const currentUser = await user;
      const isUserExternal = currentUser?.userType?.name === 'External';
      let tool = 'CARBON_MARKET';

      let queryResults = await this.resultsRepo
        .createQueryBuilder('result')
        .leftJoinAndMapOne(
          'result.assessment',
          Assessment,
          'assessment',
          `assessment.id = result.assessment_id and assessment.tool='CARBON_MARKET' `,
        )
        .innerJoinAndMapOne(
          'assessment.climateAction',
          ClimateAction,
          'climateAction',
          `climateAction.id = assessment.climateAction_id and not climateAction.status =-20 `,
        );

      if (isUserExternal) {
        queryResults = queryResults.innerJoinAndMapOne(
          'assessment.user',
          Country,
          'user',
          `user.id = assessment.user_id and user.id = :userid`,
        );
      } else {
        queryResults = queryResults.innerJoinAndMapOne(
          'climateAction.country',
          Country,
          'country',
          `country.id = climateAction.countryId and country.id = :countryid`,
        );
      }

      if (intervention_ids?.length > 0) {
      } else {
      }
      queryResults.where('', {
        userid: currentUser?.id,
        countryid: currentUser?.country?.id,
      });

      const results = await queryResults.getMany();
      let filteredResults = results;

      let formattedResults = await Promise.all(
        filteredResults.map(async (result) => {
          return {
            assessment_id: result.assessment.id,
            assessment: result.id,
            process_score: result.averageProcess,
            outcome_score: result.averageOutcome,
            intervention: result.assessment.climateAction?.policyName,
            intervention_id: result.assessment.climateAction?.intervention_id,
            assessment_period:
              (result.assessment.from !== null
                ? moment(result.assessment.from).format('DD/MM/yyyy')
                : null) +
              ' - ' +
              (result.assessment.to !== null
                ? moment(result.assessment.to).format('DD/MM/yyyy')
                : null),
          };
        }),
      );

      let interventions_to_filter = [];
      formattedResults.map((r) => {
        interventions_to_filter.push({
          intervention: r.intervention + '(' + r.assessment_period + ')',
          intervention_id: r.assessment,
        });
      });

      if (intervention_ids?.length > 0) {
        let ids = intervention_ids.map((id) => +id);
        formattedResults = formattedResults.filter((r) =>
          ids.includes(r.assessment),
        );
      }

      interventions_to_filter = this.getDistinctObjects(
        interventions_to_filter,
        'intervention_id',
      );
      let paginated_data = await this.paginateArray(formattedResults, options);
      return {
        interventions: interventions_to_filter,
        assessments: paginated_data,
      };
    } catch (error) {
      throw new InternalServerErrorException(error);
    }
  }

  getDistinctObjects(array, property) {
    const uniqueMap = new Map();

    return array.filter((obj) => {
      const propertyValue = obj[property];
      return uniqueMap.has(propertyValue)
        ? false
        : uniqueMap.set(propertyValue, true);
    });
  }

  async paginateArray<T>(
    data: T[],
    options: IPaginationOptions,
  ): Promise<Pagination<T>> {
    const { page, limit } = options;
    const startIndex = (Number(page) - 1) * Number(limit);
    const endIndex = Number(page) * Number(limit);

    const paginatedData = data.slice(startIndex, endIndex);
    const totalItems = data.length;
    const itemsPerPage = Number(limit);
    const totalPages = Math.ceil(totalItems / itemsPerPage);
    const currentPage = Number(page);

    const pagination: Pagination<T> = {
      items: paginatedData,
      meta: {
        totalItems,
        itemCount: paginatedData.length,
        itemsPerPage,
        totalPages,
        currentPage,
      },
    };

    return pagination;
  }

  async getSDGFrequency() {
    let user = this.userService.currentUser();
    const currentUser = await user;
    const isUserExternal = currentUser?.userType?.name === 'External';

    let data = this.repo
      .createQueryBuilder('assessmentQuestion')
      .innerJoin(
        'assessment',
        'assessment',
        'assessment.id = assessmentQuestion.assessmentId',
      )
      .innerJoin('assessment.user', 'user')
      .innerJoin('user.country', 'cntry')
      .where('assessmentQuestion.selectedSdg IS NOT NULL')
      .select('assessmentQuestion.selectedSdg as sdg')
      .addSelect('COUNT(DISTINCT assessment.id) as count')
      .addGroupBy('assessmentQuestion.selectedSdg');

    if (isUserExternal) {
      data.andWhere('user.id = :userId', { userId: currentUser.id });
    } else {
      data.andWhere('cntry.id = :countryId', {
        countryId: currentUser?.country?.id,
      });
    }

    let res = await data.execute();
    let sdgs = this.masterDataService.SDGs;

    res.map((o) => {
      o.sdg = sdgs.find((s) => s.code === o.sdg).name;
      return o;
    });

    return res;
  }

  async getSelectedSDGs(assessmnetId: number) {
    return await this.sdgAssessmentRepo
      .createQueryBuilder('sdg')
      .innerJoin(
        'sdg.assessment',
        'assessment',
        'sdg.assessmentId = assessment.id',
      )
      .innerJoinAndSelect(
        'sdg.sdg',
        'portfolioSdg',
        'portfolioSdg.id = sdg.sdgId',
      )
      .where('assessment.id = :id', { id: assessmnetId })
      .getMany();
  }

  async getAssessmentQuestionsByAssessmentId(assessmentId: number) {
    let data = this.repo
      .createQueryBuilder('assessmentQuestion')
      .leftJoinAndSelect(
        'assessmentQuestion.assessment',
        'assessment',
        'assessment.id = assessmentQuestion.assessmentId',
      )
      .leftJoinAndSelect(
        'assessmentQuestion.question',
        'question',
        'question.id = assessmentQuestion.questionId',
      )
      .leftJoinAndSelect(
        'assessmentQuestion.characteristic',
        'characteristic',
        'characteristic.id = assessmentQuestion.characteristicId',
      )
      .leftJoinAndSelect(
        'assessmentQuestion.selectedSdg',
        'selectedSdg',
        'selectedSdg.id = assessmentQuestion.selectedSdgId',
      )
      .leftJoinAndMapMany(
        'assessmentQuestion.assessmentAnswers',
        CMAssessmentAnswer,
        'assessmnetAnswer',
        'assessmnetAnswer.assessmentQuestionId = assessmentQuestion.id',
      )
      .leftJoinAndSelect(
        'assessmnetAnswer.answer',
        'answer',
        'answer.id = assessmnetAnswer.answerId',
      )
      .where('assessment.id = :id', { id: assessmentId })
      // The CM form uses Array.find() on this list, i.e. the first row per
      // question wins. Order deterministically (most recently edited first)
      // so the form and the report (getResults) agree on which duplicate row
      // is authoritative.
      .orderBy('assessmentQuestion.editedOn', 'DESC')
      .addOrderBy('assessmentQuestion.id', 'DESC')
      .addOrderBy('assessmnetAnswer.id', 'DESC');

    return await data.getMany();
  }
  async getDocumentListForReport(
    assessmentId: number,
  ): Promise<CMAssessmentQuestion[]> {
    let result = await this.assessmentQuestionRepo
      .createQueryBuilder('aq')
      .innerJoin(
        'aq.assessment',
        'assessment',
        'assessment.id = aq.assessmentId',
      )
      .leftJoinAndSelect(
        'aq.characteristic',
        'characteristic',
        'characteristic.id = aq.characteristicId',
      )
      .leftJoinAndSelect(
        'characteristic.category',
        'category',
        'category.id = characteristic.category_id',
      )
      .leftJoinAndMapMany(
        'aq.assessmentAnswers',
        CMAssessmentAnswer,
        'assessmentAnswers',
        'assessmentAnswers.assessmentQuestionId = aq.id',
      )
      .where('assessment.id = :id and aq.uploadedDocumentPath is not null ', {
        id: assessmentId,
      })
      .getMany();
    return result;
  }

  async getCMDefaultValues(characteristic_id: number) {
    try {
      return await this.cmDefaultValueRepo
        .createQueryBuilder('default_value')
        .innerJoin(
          'default_value.characteristic',
          'characteristic',
          'characteristic.id = default_value.characteristicId',
        )
        .where('characteristic.id = :id', { id: characteristic_id })
        .getMany();
    } catch (error) {
      throw new InternalServerErrorException();
    }
  }

  async deleteCMAssessment(assessementId: number) {
    try {
      await this.assessmentCMDetailService.deleteCmAssessmentDetail(
        assessementId,
      );
      let assessmentQuestions = await this.repo
        .createQueryBuilder('cmAssessmentQuestion')
        .innerJoin(
          'cmAssessmentQuestion.assessment',
          'assessment',
          'assessment.id = cmAssessmentQuestion.assessmentId',
        )
        .select(['cmAssessmentQuestion.id'])
        .where('assessment.id = :assessmentId', { assessmentId: assessementId })
        .getMany();

      if (assessmentQuestions && assessmentQuestions.length > 0) {
        let assessmentQuestionIds = assessmentQuestions.map((q) => q.id);
        await this.cMAssessmentAnswerService.deleteAssessmentAnswers(
          assessmentQuestionIds,
        );

        for await (let id of assessmentQuestionIds) {
          await this.repo.delete({ id: id });
        }
      } else {
      }
    } catch (error) {
      throw new InternalServerErrorException(error);
    }
  }
}
export class CharacteristicData {
  characteristic: string;
  relevance: string;
  ch_weight: number;
  score: number;
}

export class QuestionData {
  question: string = '-';
  weight: string = '-';
  score: string = '-';
  justification = '-';
  label: string = '';
  document: string = '';
}

export class CharacteristicProcessData {
  name: string;
  code: string;
  relevance: number;
  weight: number;
  score: number;
  ch_score: number;
  rawChScore?: number | null;
  questions: QuestionData[];
  raw_questions: QuestionData[];
}

export class OutcomeResult {
  characteristic: string;
  ch_code: string;
  question: string;
  score: string;
  justification: string;
  document: string;
  category: Category;
  SDG: string;
  outcome_score: string;
  weight: number;
  starting_situation: string;
  expected_impact: string;
  SDG_indicator: string;
  adaptation: string;
}
