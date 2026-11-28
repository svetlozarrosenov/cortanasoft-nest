import { Injectable, NotFoundException } from '@nestjs/common';
import { HrScope as HrScopeLevel } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * Whose data a viewer may see in the HR pages. `all: true` = no restriction
 * (the code path is exactly the one that existed before scopes). Otherwise
 * `userIds` lists the people — always including the viewer.
 */
export type HrScope =
  | { all: true }
  | { all: false; userIds: string[]; level: 'TEAM' | 'DIRECT' | 'SELF' };

export const ALL_SCOPE: HrScope = { all: true };

interface TreeNode {
  ucId: string;
  userId: string;
  managerUcId: string | null;
  level: HrScopeLevel;
  active: boolean;
}

export interface CompanyTree {
  byUser: Map<string, TreeNode>;
  children: Map<string, TreeNode[]>; // manager membership id → direct reports
}

/** True when the person is inside the scope */
export const inScope = (scope: HrScope, userId: string): boolean =>
  scope.all || scope.userIds.includes(userId);

/** Prisma filter on a `userId` column; `{}` when there is no restriction */
export const scopeWhere = (scope: HrScope): { userId?: { in: string[] } } =>
  scope.all ? {} : { userId: { in: scope.userIds } };

/**
 * A record of someone outside the scope is reported as missing, not as
 * forbidden — the answer must not reveal that it exists.
 */
export function assertInScope(scope: HrScope, userId: string, what = 'Record') {
  if (!inScope(scope, userId)) {
    throw new NotFoundException(`${what} not found`);
  }
}

@Injectable()
export class HrScopeService {
  constructor(private prisma: PrismaService) {}

  /** The reporting structure of a company, read once per request */
  async loadTree(companyId: string): Promise<CompanyTree> {
    const rows = await this.prisma.userCompany.findMany({
      where: { companyId },
      select: {
        id: true,
        userId: true,
        managerId: true,
        hrScope: true,
        user: { select: { isActive: true } },
      },
    });
    const byUser = new Map<string, TreeNode>();
    const children = new Map<string, TreeNode[]>();
    for (const r of rows) {
      const node: TreeNode = {
        ucId: r.id,
        userId: r.userId,
        managerUcId: r.managerId,
        level: r.hrScope,
        active: r.user.isActive,
      };
      byUser.set(r.userId, node);
      if (r.managerId) {
        const list = children.get(r.managerId) ?? [];
        list.push(node);
        children.set(r.managerId, list);
      }
    }
    return { byUser, children };
  }

  /** The scope of one person inside an already loaded tree */
  scopeIn(tree: CompanyTree, viewerId: string): HrScope {
    const me = tree.byUser.get(viewerId);
    // Not a member of the company → nothing but their own (nothing, in effect)
    if (!me) return { all: false, userIds: [viewerId], level: 'SELF' };
    if (me.level === 'ALL') return ALL_SCOPE;
    if (me.level === 'SELF') {
      return { all: false, userIds: [viewerId], level: 'SELF' };
    }
    const ids = new Set<string>([viewerId]);
    const direct = tree.children.get(me.ucId) ?? [];
    if (me.level === 'DIRECT') {
      for (const c of direct) ids.add(c.userId);
      return { all: false, userIds: [...ids], level: 'DIRECT' };
    }
    // TEAM: the whole subtree. `seen` guards against a loop in old data.
    const seen = new Set<string>([me.ucId]);
    const queue = [...direct];
    while (queue.length) {
      const node = queue.shift()!;
      if (seen.has(node.ucId)) continue;
      seen.add(node.ucId);
      ids.add(node.userId);
      queue.push(...(tree.children.get(node.ucId) ?? []));
    }
    return { all: false, userIds: [...ids], level: 'TEAM' };
  }

  async resolve(companyId: string, viewerId: string): Promise<HrScope> {
    // The common case — no restriction — costs one small query
    const me = await this.prisma.userCompany.findFirst({
      where: { companyId, userId: viewerId },
      select: { hrScope: true },
    });
    if (me?.hrScope === 'ALL') return ALL_SCOPE;
    return this.scopeIn(await this.loadTree(companyId), viewerId);
  }

  /** The chain of managers above a person, nearest first */
  managersAbove(tree: CompanyTree, userId: string): string[] {
    const byUc = new Map([...tree.byUser.values()].map((n) => [n.ucId, n]));
    const chain: string[] = [];
    const seen = new Set<string>();
    let cursor = tree.byUser.get(userId)?.managerUcId ?? null;
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      const node = byUc.get(cursor);
      if (!node) break;
      chain.push(node.userId);
      cursor = node.managerUcId;
    }
    return chain;
  }
}
