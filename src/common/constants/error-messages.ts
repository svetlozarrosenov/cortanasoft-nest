/**
 * Централизирани съобщения за грешки на български език
 * Използват се във всички сървиси за консистентност
 */

export const ErrorMessages = {
  // ==================== Общи грешки ====================
  common: {
    notFound: 'Записът не е намерен',
    unauthorized: 'Нямате права за това действие',
    forbidden: 'Достъпът е забранен',
    badRequest: 'Невалидна заявка',
    internalError: 'Възникна грешка. Моля, опитайте отново.',
    validationFailed: 'Невалидни данни',
    // Резервен текст — клиентът показва преведено съобщение по code/details
    missingPermission: (permission: string) =>
      `Нямате право за това действие (${permission}). Свържете се с администратора си.`,
    userNotAuthenticated: 'Потребителят не е удостоверен',
    noRoleAssigned: 'Няма зададена роля за тази компания',
  },

  // ==================== Prisma / Database грешки ====================
  database: {
    uniqueViolation: 'Запис с тези данни вече съществува',
    foreignKeyViolation:
      'Не може да се изтрие запис, който се използва от други данни',
    recordNotFound: 'Записът не е намерен',
    connectionError: 'Грешка при свързване с базата данни',
  },

  // ==================== AI (Cortana) ====================
  ai: {
    notConfigured:
      'AI не е настроен за тази компания. Добавете Anthropic API ключ в Настройки > AI.',
    outputTruncated:
      'Документът е твърде голям за един анализ — отговорът на AI беше отрязан. Разделете го на части или въведете редовете ръчно.',
  },

  // ==================== Продукти ====================
  products: {
    notFound: 'Продуктът не е намерен',
    skuExists: (sku: string) =>
      `Продукт с артикулен номер "${sku}" вече съществува`,
    categoryNotFound: 'Категорията не е намерена',
    categoryExists: (name: string) => `Категория "${name}" вече съществува`,
    cannotDeleteCategoryWithProducts:
      'Не може да изтриете категория с продукти',
    cannotDeleteCategoryWithSubcategories:
      'Не може да изтриете категория с подкатегории',
    cannotDeleteWithOrders:
      'Не може да изтриете продукт, който има поръчки. Деактивирайте го вместо това.',
    cannotDeleteWithInventory:
      'Не може да изтриете продукт с налични количества',
  },

  // ==================== Клиенти ====================
  sites: {
    notFound: 'Обектът не е намерен',
  },
  workShifts: {
    notFound: 'Смяната не е намерена',
    employeeNotInCompany: 'Служителят не е част от компанията',
    invalidTimes: 'Началният и крайният час не може да са еднакви',
    invalidRange: 'Невалиден период',
    noDates:
      'Няма нито един ден в избрания период за избраните дни от седмицата',
    weekMustStartMonday: 'Седмицата трябва да започва от понеделник',
    invalidBreak:
      'Почивката трябва да е „от–до“ изцяло вътре в смяната (не се поддържа при нощна смяна)',
    alreadyRecorded: 'За този ден вече има въведено присъствие',
    pastDate:
      'Графикът се планира от днес нататък. За минал ден отбележи присъствие в Присъствие.',
    pastShiftLocked:
      'Смяна за минал ден не се променя — може само да се изтрие.',
  },
  employeeAdvances: {
    notFound: 'Авансът не е намерен',
    employeeNotInCompany: 'Служителят не е част от компанията',
    invalidAmount: 'Сумата трябва да е положителна',
  },
  customerContacts: {
    notFound: 'Лицето за контакт не е намерено',
  },
  customers: {
    notFound: 'Клиентът не е намерен',
    companyNameRequired: 'Името на фирмата е задължително за фирмени клиенти',
    personalNameRequired:
      'Името или фамилията са задължителни за физически лица',
    eikExists: 'Клиент с този ЕИК вече съществува',
    cannotDeleteWithOrders:
      'Не може да изтриете клиент с поръчки. Деактивирайте го вместо това.',
    countryNotFound: 'Държавата не е намерена',
  },

  // ==================== Поръчки ====================
  orders: {
    notFound: 'Поръчката не е намерена',
    mustHaveItems: 'Поръчката трябва да има поне един артикул',
    locationNotFound: 'Локацията не е намерена',
    productsNotFound: 'Един или повече продукти не са намерени',
    directDeliveryService:
      'Услуга не може да бъде директна доставка — няма какво да се достави от доставчик',
    deliveredNotEditable:
      'Доставена продажба не се редактира. Върнете я в „Потвърдена“, направете промяната и я доставете отново.',
    cannotConfirmWithoutItems: 'Не може да потвърдите поръчка без артикули',
    alreadyCancelled: 'Поръчката вече е отменена',
    alreadyReturned: 'Продажбата вече е върната',
    canOnlyDeletePending: 'Може да изтриете само чакащи поръчки',
    invalidStatusTransition: 'Невалиден преход на статус',
    canOnlyReopenCancelled:
      'Само анулирани поръчки могат да бъдат възстановени',
    cancelledUseReopen:
      'Анулирана поръчка не може да сменя статус директно — първо я възстановете (Върни в „Чакаща")',
  },

  // ==================== Доставчици ====================
  suppliers: {
    notFound: 'Доставчикът не е намерен',
    eikExists: (eik: string) => `Доставчик с ЕИК "${eik}" вече съществува`,
    cannotDeleteWithOrders:
      'Не може да изтриете доставчик със заявки за покупка',
  },

  // ==================== Фактури ====================
  proformas: {
    orderCancelled: 'Не може да се издаде проформа по анулирана продажба',
    amountExceedsTotal: 'Сумата надвишава стойността на продажбата',
  },
  invoices: {
    notFound: 'Фактурата не е намерена',
    orderNotFound: 'Поръчката не е намерена',
    canOnlyCreateFromConfirmed:
      'Може да създавате фактури само от потвърдени поръчки',
    canOnlyUpdateDraft: 'Може да редактирате само чернови фактури',
    canOnlyIssueDraft: 'Може да издавате само чернови фактури',
    cannotPayDraft:
      'Не може да регистрирате плащане на чернова фактура. Първо я издайте.',
    cannotPayCancelled: 'Не може да регистрирате плащане на анулирана фактура',
    alreadyFullyPaid: 'Фактурата вече е напълно платена',
    cannotCancelPaid:
      'Не може да анулирате платена фактура. Създайте кредитно известие.',
    cannotCancelPartiallyPaid:
      'Не може да анулирате частично платена фактура. Създайте кредитно известие.',
    alreadyCancelled: 'Фактурата вече е анулирана',
    canOnlyDeleteDraft: 'Може да изтриете само чернови фактури',
    orderFullyInvoiced:
      'Поръчката е изцяло фактурирана — няма остатък за издаване',
    invalidInvoiceAmount: 'Невалидна сума за фактуриране',
    amountExceedsRemainder:
      'Сумата надвишава остатъка от поръчката, който не е фактуриран',
    regularMustCoverRemainder:
      'Обикновената фактура се издава за целия нефактуриран остатък — тя документира доставката. За част от сумата преди доставка издайте авансова фактура.',
    advanceExceedsOrder: 'Сумата на аванса надвишава остатъка от поръчката',
    cannotMixAdvanceWithRegular:
      'На тази поръчка вече има стандартни фактури — не може да се издава авансова. Създайте кредитно известие първо.',
    cannotMixRegularWithAdvance:
      'На тази поръчка вече има авансови фактури — трябва да се издаде финална фактура с приспадане.',
    advanceNotFound: 'Авансовата фактура не е намерена',
    notAnAdvanceInvoice: 'Посочената фактура не е авансова',
    advanceNotOnOrder: 'Авансовата фактура не е свързана с тази поръчка',
    advanceAlreadyDeducted: 'Авансовата фактура вече е приспадната във финална',
    advanceCancelled: 'Авансовата фактура е анулирана',
    cannotCancelDeductedAdvance:
      'Не може да анулирате авансова фактура, която е приспадната във финална. Първо анулирайте финалната.',
    finalRequiresAdvances:
      'За издаване на финална фактура изберете поне една авансова за приспадане',
    deductionsExceedOrder:
      'Общата сума на избраните аванси надвишава общата сума на поръчката',
    billToCustomerNotFound: 'Клиентът за фактуриране не е намерен',
    cannotEditCancelledProforma: 'Анулирана проформа не може да се редактира',
    cannotCorrectCancelled: 'Анулирана фактура не може да се коригира',
    cannotCorrectWithoutOrder: 'Коригират се само фактури към продажба',
    cannotCorrectType:
      'Коригират се само обикновени, авансови и окончателни фактури',
    cannotCorrectDeductedAdvance:
      'Авансът е приспаднат в окончателна фактура — коригирайте окончателната.',
  },

  // ==================== Приемо-предавателни протоколи ====================
  acceptanceProtocols: {
    notFound: 'Приемо-предавателният протокол не е намерен',
    orderNotFound: 'Поръчката не е намерена',
    mustHaveItems: 'Протоколът трябва да съдържа поне един артикул',
    quantityMustBePositive: 'Количеството трябва да е положително число',
    alreadyCancelled: 'Протоколът вече е анулиран',
  },

  // ==================== Инвентар ====================
  inventory: {
    batchNotFound: 'Партидата не е намерена',
    storageZoneNotFound: 'Зоната за съхранение не е намерена в тази локация',
    locationNotFound: 'Локацията не е намерена',
    productNotFound: 'Продуктът не е намерен',
    goodsReceiptNotFound: 'Стоковата разписка не е намерена',
    insufficientStock: 'Недостатъчна наличност',
    serialNotFound: 'Серийният номер не е намерен',
    serialDuplicate: (sn: string) =>
      `Сериен номер "${sn}" вече съществува за този продукт`,
    serialNotInStock: 'Серийният номер не е наличен на склад',
    serialRequired: (name: string) =>
      `Трябва да изберете сериен номер за продукт "${name}"`,
  },

  // ==================== Локации ====================
  locations: {
    notFound: 'Локацията не е намерена',
    codeExists: (code: string) => `Локация с код "${code}" вече съществува`,
    cannotDeleteWithInventory: 'Не може да изтриете локация с налични продукти',
    zoneCodeExists: (code: string) =>
      `Зона с код "${code}" вече съществува в тази локация`,
    zoneNotFound: 'Зоната не е намерена',
    cannotDeleteZoneWithInventory:
      'Не може да изтриете зона с налични продукти',
  },

  // ==================== Стокови разписки ====================
  goodsReceipts: {
    notFound: 'Стоковата разписка не е намерена',
    companyNotFound: 'Компанията не е намерена',
    locationNotFound: 'Локацията не е намерена',
    supplierNotFound: 'Доставчикът не е намерен',
    productsNotFound: 'Един или повече продукти не са намерени',
    serviceNotAllowed:
      'Услуга не може да бъде ред в доставка — въведете я в „Разходи по доставката“',
    canOnlyUpdateExpected:
      'Може да редактирате само неполучени доставки (очаквани или в транзит)',
    canOnlyConfirmDraft: 'Може да потвърдите само чернови разписки',
    cannotConfirmWithoutItems: 'Не може да потвърдите разписка без артикули',
    alreadyCancelled: 'Доставката вече е анулирана',
    canOnlyDeleteExpected: 'Може да изтриете само очаквани доставки',
    invalidStatusTransition: 'Невалиден преход на статус',
  },

  // ==================== Потребители ====================
  impersonation: {
    self: 'Не можете да влезете като себе си',
    ownerCompany: 'Не може да се влиза като потребител на фирмата-собственик',
    companyInactive: 'Фирмата е неактивна',
    notActive: 'Няма активна сесия „Влез като"',
    notAllowed: 'Това действие не е позволено в сесия „Влез като"',
  },
  users: {
    notFound: 'Потребителят не е намерен',
    emailExists: 'Потребител с този имейл вече съществува',
    invalidCredentials: 'Невалиден имейл или парола',
    accountInactive: 'Акаунтът е деактивиран',
    cannotDeleteSelf: 'Не може да изтриете собствения си акаунт',
  },

  // ==================== Роли ====================
  roles: {
    notFound: 'Ролята не е намерена',
    nameExists: 'Роля с това име вече съществува',
    cannotDeleteWithUsers: 'Не може да изтриете роля, която има потребители',
    cannotDeleteDefault: 'Не може да изтриете ролята по подразбиране',
  },

  // ==================== Компании ====================
  companies: {
    notFound: 'Компанията не е намерена',
    eikExists: 'Компания с този ЕИК вече съществува',
    cannotDeleteOwner: 'Не може да изтриете собственическата компания',
  },

  // ==================== Служители ====================
  employees: {
    notFound: 'Служителят не е намерен',
    userNotFound: 'Потребителят не е намерен',
    departmentNotFound: 'Отделът не е намерен',
    managerNotFound: 'Мениджърът не е намерен',
  },

  // ==================== Отдели ====================
  departments: {
    notFound: 'Отделът не е намерен',
    nameExists: 'Отдел с това име вече съществува',
    cannotDeleteWithEmployees: 'Не може да изтриете отдел със служители',
  },

  // ==================== Присъствия ====================
  attendance: {
    notFound: 'Записът за присъствие не е намерен',
    alreadyCheckedIn: 'Вече сте отбелязали начало на работния ден',
    notCheckedIn: 'Не сте отбелязали начало на работния ден',
    alreadyCheckedOut: 'Вече сте отбелязали край на работния ден',
  },

  // ==================== Отпуски ====================
  leaves: {
    notFound: 'Молбата за отпуска не е намерена',
    overlapping: 'Има застъпващ се период с друга молба за отпуска',
    cannotModifyApproved: 'Не може да редактирате одобрена молба',
    cannotDeleteApproved: 'Не може да изтриете одобрена молба',
    insufficientBalance: 'Недостатъчен баланс за този тип отпуска',
  },

  // ==================== Тикети ====================
  tickets: {
    notFound: 'Тикетът не е намерен',
    commentNotFound: 'Коментарът не е намерен',
    cannotDeleteClosed: 'Не може да изтриете затворен тикет',
    invalidStatusTransition: 'Невалиден преход на статус на задача',
    invalidTimeFormat:
      'Невалиден формат за време. Примери: "1d 2h", "3h 30m", "45m"',
    timeLogNotFound: 'Записът за време не е намерен',
  },

  // ==================== Спринтове ====================
  sprints: {
    notFound: 'Спринтът не е намерен',
    invalidStatusTransition: 'Невалиден преход на статус на спринт',
  },

  // ==================== CRM ====================
  crm: {
    contactNotFound: 'Контактът не е намерен',
    companyNotFound: 'CRM компанията не е намерена',
    leadNotFound: 'Лийдът не е намерен',
    dealNotFound: 'Сделката не е намерена',
    callNotFound: 'Обаждането не е намерено',
    emailNotFound: 'Имейлът не е намерен',
  },

  // ==================== Планове на компании ====================
  companyPlans: {
    notFound: 'Планът не е намерен',
    companyNotFound: 'Компанията не е намерена',
    cannotDeleteActive: 'Не може да изтриете активен план',
  },

  // ==================== Демо заявки ====================
  demoRequests: {
    notFound: 'Демо заявката не е намерена',
  },

  // ==================== Рецепти (BOM) ====================
  bom: {
    notFound: 'Рецептата не е намерена',
    nameExists: (name: string) => `Рецепта с име "${name}" вече съществува`,
    productNotFound: 'Продуктът не е намерен',
    materialNotFound: 'Един или повече материали не са намерени',
    circularReference: 'Материалът не може да бъде същият като готовия продукт',
    cannotDeleteWithProductionOrders:
      'Не може да изтриете рецепта, която се използва в производствени поръчки',
    mustHaveItems: 'Рецептата трябва да има поне една съставка',
  },

  // ==================== Производство ====================
  production: {
    notFound: 'Производствената поръчка не е намерена',
    bomNotFound: 'Рецептата не е намерена',
    productNotFound: 'Продуктът не е намерен',
    locationNotFound: 'Локацията не е намерена',
    canOnlyUpdateDraftOrPlanned:
      'Може да редактирате само чернови или планирани поръчки',
    canOnlyStartDraftOrPlanned:
      'Може да стартирате само чернови или планирани поръчки',
    canOnlyCompleteInProgress: 'Може да завършите само поръчки в производство',
    cannotCompleteWithoutMaterials:
      'Не може да завършите производство без изписани материали. Изпишете вложените материали (Изпиши материал) и опитайте отново.',
    alreadyCancelled: 'Поръчката вече е отменена',
    cannotCancelCompleted:
      'Не може да отмените завършена производствена поръчка',
    canOnlyDeleteDraft: 'Може да изтриете само чернови поръчки',
    insufficientMaterials: (
      productName: string,
      available: number,
      required: number,
    ) =>
      `Недостатъчна наличност за "${productName}" - налични: ${available}, необходими: ${required}`,
    customerNotFound: 'Клиентът не е намерен',
    canOnlyIssueInProgress:
      'Може да изписвате материали само по поръчка в производство',
    issuanceNotFound: 'Записът за изписване не е намерен',
    alreadyReturned: 'Материалът вече е върнат',
    cannotReturnCompleted: 'Не може да върнете материал от завършена поръчка',
  },

  // ==================== Сервиз ====================
  // ==================== Доставки / куриери ====================
  shipping: {
    codNotConfigured:
      'Пратката е с наложен платеж, но наложеният платеж не е включен в настройките на Еконт. Включете го и въведете номера на споразумението с Еконт, или издайте етикета без наложен платеж (сума 0).',
    econtCancelFailed: 'Еконт не позволи изтриване на етикета',
    pigeonNotConfigured:
      'Pigeon Express не е конфигуриран. Въведете API ключ и секрет в Настройки > Куриери > Pigeon.',
    pigeonCancelFailed: 'Pigeon не позволи анулиране на пратката',
    pigeonDimensionsRequired:
      'Pigeon изисква дължина, ширина и височина на пратката',
    pigeonNoSenderAddress:
      'В профила ви в Pigeon няма запазен адрес на подател. Добавете адрес там или изберете предаване в офис.',
    activeShipmentExists: (shipmentNumber: string) =>
      `Продажбата вече има активна товарителница ${shipmentNumber}. Анулирайте я, за да издадете нова.`,
  },

  service: {
    orderNotFound: 'Сервизната заявка не е намерена',
    assetNotFound: 'Активът не е намерен',
    contractNotFound: 'Договорът не е намерен',
    partNotFound: 'Резервната част не е намерена',
    laborNotFound: 'Записът за труд не е намерен',
    attachmentNotFound: 'Прикаченият файл не е намерен',
    invalidStatusTransition: (from: string, to: string) =>
      `Невалиден преход на статус от "${from}" към "${to}"`,
    cannotEditClosed: 'Не може да редактирате приключена заявка',
    canOnlyDeleteNewOrCanceled:
      'Може да изтриете само нови или отказани заявки',
    timerAlreadyRunning:
      'Имате стартиран таймер по тази заявка. Спрете го преди да започнете нов.',
    noActiveTimer: 'Няма стартиран таймер по тази заявка',
  },
};

/**
 * Помощна функция за получаване на преведено Prisma съобщение за грешка
 */
export function getPrismaErrorMessage(error: any): string {
  // P2002 - Unique constraint violation
  if (error.code === 'P2002') {
    // Съставните ключове започват с companyId (напр. [companyId, offerNumber]);
    // той не говори нищо на потребителя, затова взимаме следващото поле.
    const target: string[] = Array.isArray(error.meta?.target)
      ? error.meta.target
      : [];
    const field = target.find((f) => f !== 'companyId') ?? target[0];
    if (field) {
      const fieldTranslations: Record<string, string> = {
        email: 'имейл',
        eik: 'ЕИК',
        sku: 'артикулен номер',
        code: 'код',
        name: 'име',
        vatNumber: 'ДДС номер',
        offerNumber: 'номер на оферта',
        orderNumber: 'номер на продажба',
        invoiceNumber: 'номер на фактура',
        proformaNumber: 'номер на проформа',
        number: 'номер',
      };
      const translatedField = fieldTranslations[field] || field;
      return `Запис с този ${translatedField} вече съществува`;
    }
    return ErrorMessages.database.uniqueViolation;
  }

  // P2003 - Foreign key constraint violation
  if (error.code === 'P2003') {
    return ErrorMessages.database.foreignKeyViolation;
  }

  // P2025 - Record not found
  if (error.code === 'P2025') {
    return ErrorMessages.database.recordNotFound;
  }

  // P2014 - Required relation violation
  if (error.code === 'P2014') {
    return 'Не може да се изтрие запис, защото има свързани данни';
  }

  // P2000 - Value too long for column
  if (error.code === 'P2000') {
    const column = error.meta?.column_name || 'поле';
    return `Стойността е твърде дълга за ${column}`;
  }

  // P2005 - Invalid value for field
  if (error.code === 'P2005') {
    const field = error.meta?.field_name || 'поле';
    return `Невалидна стойност за ${field}`;
  }

  // P2006 - Invalid value provided
  if (error.code === 'P2006') {
    const field = error.meta?.field_name || 'поле';
    return `Невалидна стойност за ${field}`;
  }

  // P2011 - Null constraint violation
  if (error.code === 'P2011') {
    const constraint = error.meta?.constraint || 'поле';
    return `Полето ${constraint} не може да бъде празно`;
  }

  // P2012 - Missing required value
  if (error.code === 'P2012') {
    const field = error.meta?.path || 'поле';
    return `Липсва задължителна стойност за ${field}`;
  }

  // P2024 - Connection pool timeout
  if (error.code === 'P2024') {
    return 'Сървърът е временно претоварен. Моля, опитайте отново след малко.';
  }

  // Generic fallback - don't expose internal error codes to users
  return 'Възникна неочаквана грешка. Моля, опитайте отново.';
}
