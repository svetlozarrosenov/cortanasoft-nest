import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';
import { PushNotificationsService } from '../push-notifications/push-notifications.service';
import { HrScopeService } from '../common/hr-scope/hr-scope.service';
import { PerformanceService, stageOf } from './performance.service';

const DAY = 86_400_000;

/**
 * Reminders for running review cycles, once a morning (Sofia time): a week
 * and a day before each deadline, and the day after it. An overdue manager
 * assessment is also raised with that manager's own manager — reviews most
 * often stall exactly there, and no nudge reaches the person who can unblock it.
 */
@Injectable()
export class PerformanceCronService {
  private readonly logger = new Logger(PerformanceCronService.name);

  constructor(
    private prisma: PrismaService,
    private push: PushNotificationsService,
    private hrScope: HrScopeService,
    private performance: PerformanceService,
  ) {}

  @Cron('0 9 * * *', { timeZone: 'Europe/Sofia' })
  async run() {
    const todayKey = new Date().toLocaleDateString('en-CA', {
      timeZone: 'Europe/Sofia',
    });
    await this.runForDate(todayKey);
  }

  /** Split out for tests and for a manual run */
  async runForDate(todayKey: string) {
    const today = new Date(todayKey + 'T00:00:00.000Z').getTime();
    // Days from today to a deadline: 7 and 1 ahead, -1 = it passed yesterday
    const hits = (due: Date | null) => {
      if (!due) return null;
      const diff = Math.round((due.getTime() - today) / DAY);
      return diff === 7 || diff === 1 || diff === -1 ? diff : null;
    };

    const cycles = await this.prisma.reviewCycle.findMany({
      where: { status: 'ACTIVE' },
      include: {
        reviews: {
          select: {
            userId: true,
            reviewerId: true,
            selfSubmittedAt: true,
            managerSubmittedAt: true,
            sharedAt: true,
            acknowledgedAt: true,
          },
        },
      },
    });

    let reminded = 0;
    let escalated = 0;
    for (const cycle of cycles) {
      const selfHit = cycle.includeSelf ? hits(cycle.selfDueAt) : null;
      const managerHit = hits(cycle.managerDueAt);
      if (selfHit === null && managerHit === null) continue;

      const due = cycle.reviews.filter((r) => {
        const stage = stageOf({ ...r, cycle });
        if (stage === 'SELF') return selfHit !== null || managerHit !== null;
        if (stage === 'MANAGER' || stage === 'TO_SHARE') return managerHit !== null;
        return false;
      });
      if (due.length === 0) continue;
      const res = await this.performance.sendReminders(
        cycle.companyId,
        cycle,
        due,
      );
      reminded += res.reminded;

      // The manager deadline passed yesterday → tell the manager's manager
      if (managerHit === -1) {
        const late = [
          ...new Set(
            due
              .filter((r) => !r.managerSubmittedAt && r.reviewerId)
              .map((r) => r.reviewerId!),
          ),
        ];
        if (late.length === 0) continue;
        const tree = await this.hrScope.loadTree(cycle.companyId);
        const bosses = new Set<string>();
        for (const id of late) {
          const boss = this.hrScope.managersAbove(tree, id)[0];
          if (boss) bosses.add(boss);
        }
        if (bosses.size) {
          await this.push.sendToUsers([...bosses], {
            title: 'Просрочени оценки в екипа ви',
            body: `„${cycle.name}“: ръководители от екипа ви не са изпратили оценките си в срок.`,
            url: `/dashboard/${cycle.companyId}/hr/performance/my`,
            tag: `review-escalation-${cycle.id}`,
          });
          escalated += bosses.size;
        }
      }
    }
    if (reminded || escalated) {
      this.logger.log(
        `Review reminders ${todayKey}: ${reminded} reminded, ${escalated} escalated`,
      );
    }
    return { reminded, escalated };
  }
}
