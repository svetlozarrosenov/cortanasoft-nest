import {
  CanActivate,
  ExecutionContext,
  Injectable,
  createParamDecorator,
} from '@nestjs/common';
import { HrScopeService, assertInScope } from './hr-scope.service';
import type { HrScope } from './hr-scope.service';

/**
 * Works out, once per request, whose data the caller may see and puts it on
 * the request. Goes after JwtAuthGuard + CompanyAccessGuard (+ the role
 * check): the role says what the caller may do, this says for whom.
 *
 * A route that names a person in the path (`:userId`) is refused right here
 * when that person is outside the scope. Everything else — lists and single
 * records — is narrowed by the services, which receive the scope through
 * `@Scope()`.
 */
@Injectable()
export class HrScopeGuard implements CanActivate {
  constructor(private hrScope: HrScopeService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const scope = await this.hrScope.resolve(
      request.params.companyId,
      request.user.id,
    );
    request.hrScope = scope;
    if (request.params.userId) {
      assertInScope(scope, request.params.userId, 'Employee');
    }
    return true;
  }
}

/** The scope worked out by HrScopeGuard */
export const Scope = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): HrScope =>
    ctx.switchToHttp().getRequest().hrScope,
);
