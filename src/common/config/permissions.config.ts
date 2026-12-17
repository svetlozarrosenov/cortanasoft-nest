// Конфигурация на всички permissions в системата
// Структура: модули -> страници -> таблици -> колони

export interface ColumnPermission {
  key: string;
  labelKey: string;
  // Колона, която се дава само изрично от редактора на ролите: не се добавя
  // автоматично към стари роли при нормализация и не е отметната по подразбиране.
  optIn?: boolean;
  // Column that is ticked by default in a new role, but is NOT added to roles
  // saved before it existed: those get it from the roles editor.
  newRolesOnly?: boolean;
}

export interface TablePermission {
  key: string;
  labelKey: string;
  columns: ColumnPermission[];
}

export interface PagePermission {
  key: string;
  labelKey: string;
  actions: string[]; // view, create, edit, delete
  tables?: TablePermission[];
}

export interface ModulePermission {
  key: string;
  labelKey: string;
  icon: string;
  pages: PagePermission[];
}

// Структура на permissions JSON в Role модела
export interface RolePermissions {
  modules: {
    [moduleKey: string]: {
      enabled: boolean;
      pages: {
        [pageKey: string]: {
          enabled: boolean;
          actions: {
            view: boolean;
            create: boolean;
            edit: boolean;
            delete: boolean;
          };
          tables?: {
            [tableKey: string]: {
              enabled: boolean;
              columns: string[]; // Списък с видими колони
            };
          };
        };
      };
    };
  };
}

// Конфигурация на всички модули и техните permissions
export const PERMISSIONS_CONFIG: ModulePermission[] = [
  {
    key: 'dashboard',
    labelKey: 'modules.dashboard.title',
    icon: 'LayoutDashboard',
    pages: [
      {
        key: 'overview',
        labelKey: 'modules.dashboard.overview',
        actions: ['view'],
        tables: [
          {
            key: 'recentActivity',
            labelKey: 'modules.dashboard.recentActivity',
            columns: [
              { key: 'date', labelKey: 'common.date' },
              { key: 'action', labelKey: 'common.action' },
              { key: 'user', labelKey: 'common.user' },
              { key: 'details', labelKey: 'common.details' },
            ],
          },
          {
            key: 'statistics',
            labelKey: 'modules.dashboard.statistics',
            columns: [
              { key: 'metric', labelKey: 'common.metric' },
              { key: 'value', labelKey: 'common.value' },
              { key: 'change', labelKey: 'common.change' },
            ],
          },
        ],
      },
    ],
  },
  {
    key: 'crm',
    labelKey: 'modules.crm.title',
    icon: 'Users',
    pages: [
      {
        key: 'customers',
        labelKey: 'modules.crm.customers',
        actions: ['view', 'create', 'edit', 'delete'],
        tables: [
          {
            key: 'customersList',
            labelKey: 'modules.crm.customersList',
            columns: [
              { key: 'name', labelKey: 'common.name' },
              { key: 'email', labelKey: 'common.email' },
              { key: 'phone', labelKey: 'common.phone' },
              { key: 'type', labelKey: 'common.type' },
              { key: 'status', labelKey: 'common.status' },
              { key: 'createdAt', labelKey: 'common.createdAt' },
              // Колко дължи клиентът по продажби — изрично право, за да не
              // се показва на роли, които не бива да виждат пари
              { key: 'due', labelKey: 'modules.crm.due', optIn: true },
            ],
          },
        ],
      },
      {
        // Категории клиенти (сектор, група). Без „преглед" фирмата не вижда
        // нито страницата, нито филтъра/колоната в Клиенти.
        key: 'customerCategories',
        labelKey: 'modules.crm.customerCategories',
        actions: ['view', 'create', 'edit', 'delete'],
      },
      {
        key: 'contacts',
        labelKey: 'modules.crm.contacts',
        actions: ['view', 'create', 'edit', 'delete'],
        tables: [
          {
            key: 'contactsList',
            labelKey: 'modules.crm.contactsList',
            columns: [
              { key: 'name', labelKey: 'common.name' },
              { key: 'email', labelKey: 'common.email' },
              { key: 'phone', labelKey: 'common.phone' },
              { key: 'company', labelKey: 'common.company' },
              { key: 'status', labelKey: 'common.status' },
              { key: 'createdAt', labelKey: 'common.createdAt' },
            ],
          },
        ],
      },
      {
        // Управление на партньори (прекупвачи): edit позволява маркиране на
        // клиент като партньор, задаване „Доведен от" и прехвърляне на
        // клиенти между партньори.
        key: 'partners',
        labelKey: 'modules.crm.partnersPermission',
        actions: ['view', 'edit'],
      },
      {
        key: 'deals',
        labelKey: 'modules.crm.deals',
        actions: ['view', 'create', 'edit', 'delete'],
        tables: [
          {
            key: 'dealsList',
            labelKey: 'modules.crm.dealsList',
            columns: [
              { key: 'name', labelKey: 'common.name' },
              { key: 'contact', labelKey: 'modules.crm.contact' },
              { key: 'value', labelKey: 'common.value' },
              { key: 'stage', labelKey: 'modules.crm.stage' },
              { key: 'probability', labelKey: 'modules.crm.probability' },
              {
                key: 'expectedCloseDate',
                labelKey: 'modules.crm.expectedCloseDate',
              },
            ],
          },
        ],
      },
    ],
  },
  {
    key: 'erp',
    labelKey: 'modules.erp.title',
    icon: 'Package',
    pages: [
      {
        key: 'products',
        labelKey: 'modules.erp.products',
        actions: ['view', 'create', 'edit', 'delete'],
        tables: [
          {
            key: 'productsList',
            labelKey: 'modules.erp.productsList',
            columns: [
              { key: 'sku', labelKey: 'modules.erp.sku' },
              { key: 'name', labelKey: 'common.name' },
              { key: 'createdAt', labelKey: 'modules.erp.createdAt' },
              { key: 'category', labelKey: 'modules.erp.category' },
              { key: 'price', labelKey: 'modules.erp.price' },
              // Последна доставна стойност (с разходите) — чувствителна колона
              { key: 'landedCost', labelKey: 'modules.erp.lastLandedCost' },
              { key: 'stock', labelKey: 'modules.erp.stock' },
              { key: 'status', labelKey: 'common.status' },
              { key: 'createdBy', labelKey: 'modules.erp.createdBy' },
            ],
          },
        ],
      },
      {
        key: 'categories',
        labelKey: 'modules.erp.categories',
        actions: ['view', 'create', 'edit', 'delete'],
        tables: [
          {
            key: 'categoriesList',
            labelKey: 'modules.erp.categoriesList',
            columns: [
              { key: 'name', labelKey: 'common.name' },
              { key: 'description', labelKey: 'common.description' },
            ],
          },
        ],
      },
      {
        key: 'priceLists',
        labelKey: 'modules.erp.priceLists.title',
        actions: ['view', 'create', 'edit', 'delete'],
        tables: [
          {
            key: 'priceListsList',
            labelKey: 'modules.erp.priceLists.listTable',
            columns: [
              { key: 'name', labelKey: 'common.name' },
              { key: 'products', labelKey: 'modules.erp.products' },
              { key: 'customers', labelKey: 'modules.crm.customers' },
              { key: 'status', labelKey: 'common.status' },
            ],
          },
        ],
      },
      {
        key: 'orders',
        labelKey: 'modules.erp.sales',
        actions: ['view', 'create', 'edit', 'delete'],
        tables: [
          {
            key: 'ordersList',
            labelKey: 'modules.erp.ordersList',
            columns: [
              { key: 'orderNumber', labelKey: 'modules.erp.orderNumber' },
              { key: 'customer', labelKey: 'modules.erp.customer' },
              { key: 'date', labelKey: 'common.date' },
              { key: 'total', labelKey: 'modules.erp.total' },
              { key: 'status', labelKey: 'common.status' },
              // Колоната „Доставена на" + оцветяването на реда според фактурата
              // (5 дни от доставката). Изрично право: фирмите, които не
              // фактурират тук, иначе биха видели целия списък в червено.
              {
                key: 'deliveredAt',
                labelKey: 'modules.erp.orderDeliveredAtColumn',
                optIn: true,
              },
              { key: 'paymentStatus', labelKey: 'modules.erp.paymentStatus' },
              // Видима само за роли с erp.credits.view — отделна гард в UI-а.
              { key: 'credit', labelKey: 'modules.erp.credits.panelTitle' },
            ],
          },
        ],
      },
      {
        // Контролира дали бутонът „Експедиционен лист" се показва в колоната
        // с действия на поръчките. view = може да издава/преглежда листа.
        key: 'expeditionNote',
        labelKey: 'modules.erp.expeditionNote',
        actions: ['view'],
      },
      {
        // Директна доставка (drop-ship): ред от продажба, който не минава през
        // склад, и „Доставка от доставчик" към поръчката. Без правото нищо от
        // функционалността не се показва и backend-ът отказва такива редове.
        key: 'directDelivery',
        labelKey: 'modules.erp.directDelivery.permission',
        actions: ['view'],
      },
      {
        key: 'credits',
        labelKey: 'modules.erp.credits.title',
        actions: ['view', 'create', 'edit', 'delete'],
        tables: [
          {
            key: 'creditsList',
            labelKey: 'modules.erp.creditsList',
            columns: [
              { key: 'orderNumber', labelKey: 'modules.erp.orderNumber' },
              { key: 'customer', labelKey: 'modules.erp.customer' },
              { key: 'bank', labelKey: 'modules.erp.creditBank' },
              { key: 'requestedAmount', labelKey: 'modules.erp.creditAmount' },
              { key: 'status', labelKey: 'common.status' },
              { key: 'appliedAt', labelKey: 'modules.erp.creditAppliedAt' },
            ],
          },
        ],
      },
      {
        key: 'offers',
        labelKey: 'modules.erp.offers',
        actions: ['view', 'create', 'edit', 'delete'],
      },
      {
        // Several sale lines printed on the invoice as one line with a free
        // text. Without it the sale form does not show the grouping and the
        // backend drops new groups.
        key: 'invoiceSummaryLine',
        labelKey: 'modules.erp.invoiceSummaryPermission',
        actions: ['view'],
      },
      {
        key: 'invoices',
        labelKey: 'modules.erp.invoices',
        actions: ['view', 'create', 'edit', 'delete'],
        tables: [
          {
            key: 'invoicesList',
            labelKey: 'modules.erp.invoicesList',
            columns: [
              { key: 'invoiceNumber', labelKey: 'modules.erp.invoiceNumber' },
              { key: 'customer', labelKey: 'modules.erp.customer' },
              { key: 'date', labelKey: 'common.date' },
              { key: 'dueDate', labelKey: 'modules.erp.dueDate' },
              { key: 'total', labelKey: 'modules.erp.total' },
              { key: 'status', labelKey: 'common.status' },
            ],
          },
        ],
      },
      {
        key: 'unfulfilled',
        labelKey: 'modules.erp.unfulfilled.title',
        actions: ['view'],
      },
      {
        // ERP > Пратки: всички товарителници на фирмата (Еконт/Спиди).
        // view = списък + PDF етикет; edit = проследяване и анулиране.
        // Създаването остава от продажбата (erp.orders edit).
        key: 'shipments',
        labelKey: 'modules.erp.shipmentsPage.title',
        actions: ['view', 'edit'],
      },
      {
        key: 'expenses',
        labelKey: 'modules.erp.expenses',
        actions: ['view', 'create', 'edit', 'delete'],
        tables: [
          {
            key: 'expensesList',
            labelKey: 'modules.erp.expensesList',
            columns: [
              { key: 'description', labelKey: 'common.description' },
              { key: 'supplier', labelKey: 'modules.erp.supplier' },
              { key: 'category', labelKey: 'common.category' },
              { key: 'amount', labelKey: 'modules.erp.amount' },
              { key: 'date', labelKey: 'modules.erp.expenseDate' },
              { key: 'dueDate', labelKey: 'modules.erp.expenseDueDate' },
              { key: 'paidAt', labelKey: 'modules.erp.expensePaidAt' },
              // Number of the supplier's document: the invoice, else the
              // receipt (support ticket #53). On by default in new roles;
              // existing roles get it from the roles editor.
              {
                key: 'documentNumber',
                labelKey: 'modules.erp.expenseDocumentNumber',
                newRolesOnly: true,
              },
              { key: 'status', labelKey: 'common.status' },
            ],
          },
        ],
      },
      {
        key: 'protocols',
        labelKey: 'modules.erp.protocols',
        actions: ['view', 'create', 'edit', 'delete'],
        tables: [
          {
            key: 'protocolsList',
            labelKey: 'modules.erp.protocolsList',
            columns: [
              { key: 'documentNumber', labelKey: 'modules.erp.documentNumber' },
              { key: 'type', labelKey: 'common.type' },
              { key: 'recipient', labelKey: 'modules.erp.recipient' },
              { key: 'date', labelKey: 'common.date' },
              { key: 'total', labelKey: 'modules.erp.total' },
              { key: 'status', labelKey: 'common.status' },
            ],
          },
        ],
      },
      {
        key: 'contracts',
        labelKey: 'modules.erp.contracts.title',
        actions: ['view', 'create', 'edit', 'delete'],
        tables: [
          {
            key: 'contractsList',
            labelKey: 'modules.erp.contracts.listTitle',
            columns: [
              { key: 'number', labelKey: 'modules.erp.contracts.number' },
              { key: 'title', labelKey: 'common.name' },
              {
                key: 'counterparty',
                labelKey: 'modules.erp.contracts.counterparty',
              },
              { key: 'startDate', labelKey: 'modules.erp.contracts.startDate' },
              { key: 'endDate', labelKey: 'modules.erp.contracts.endDate' },
              { key: 'files', labelKey: 'modules.erp.contracts.files' },
            ],
          },
        ],
      },
      {
        key: 'analytics',
        labelKey: 'modules.erp.profitAnalytics',
        actions: ['view'],
      },
    ],
  },
  {
    // „Обекти" — обекти на клиенти (ферми/площадки) с P&L по обект,
    // собствен модул, огледален на секцията в сайдбара. Ключът беше
    // erp.sites; старите записи в ролите се игнорират от
    // normalizePermissions — правата се дават наново през редактора.
    key: 'sites',
    labelKey: 'modules.erp.sites.title',
    icon: 'MapPin',
    pages: [
      {
        key: 'sites',
        labelKey: 'modules.erp.sites.title',
        actions: ['view', 'create', 'edit', 'delete'],
        tables: [
          {
            key: 'sitesList',
            labelKey: 'modules.erp.sites.listTable',
            columns: [
              { key: 'name', labelKey: 'common.name' },
              { key: 'address', labelKey: 'common.address' },
              { key: 'city', labelKey: 'common.city' },
              { key: 'orders', labelKey: 'modules.erp.sales' },
              // Статусът е таб (Активни / Неактивни), не колона
              { key: 'createdBy', labelKey: 'modules.erp.sites.createdBy' },
              // Сервизни фирми: обектът е на клиент — opt-in, за да не се
              // появява при фирми, чиито обекти са вътрешни проекти
              {
                key: 'customer',
                labelKey: 'modules.crm.customer',
                optIn: true,
              },
            ],
          },
        ],
      },
    ],
  },
  {
    key: 'warehouse',
    labelKey: 'modules.warehouse.title',
    icon: 'Warehouse',
    pages: [
      {
        key: 'locations',
        labelKey: 'modules.warehouse.locations',
        actions: ['view', 'create', 'edit', 'delete'],
        tables: [
          {
            key: 'locationsList',
            labelKey: 'modules.erp.locationsList',
            columns: [
              { key: 'code', labelKey: 'modules.erp.locationCode' },
              { key: 'name', labelKey: 'common.name' },
              { key: 'type', labelKey: 'common.type' },
              { key: 'address', labelKey: 'common.address' },
              { key: 'status', labelKey: 'common.status' },
            ],
          },
        ],
      },
      {
        key: 'suppliers',
        labelKey: 'modules.erp.suppliers',
        actions: ['view', 'create', 'edit', 'delete'],
        tables: [
          {
            key: 'suppliersList',
            labelKey: 'modules.erp.suppliersList',
            columns: [
              { key: 'name', labelKey: 'common.name' },
              { key: 'eik', labelKey: 'modules.erp.eik' },
              { key: 'email', labelKey: 'common.email' },
              { key: 'phone', labelKey: 'common.phone' },
              { key: 'status', labelKey: 'common.status' },
            ],
          },
        ],
      },
      {
        key: 'inventory',
        labelKey: 'modules.warehouse.inventory',
        actions: ['view', 'create', 'edit', 'delete'],
        tables: [
          {
            key: 'inventoryList',
            labelKey: 'modules.erp.inventoryList',
            columns: [
              { key: 'product', labelKey: 'modules.erp.product' },
              { key: 'warehouse', labelKey: 'modules.erp.warehouse' },
              { key: 'quantity', labelKey: 'modules.erp.quantity' },
              { key: 'reserved', labelKey: 'modules.erp.reserved' },
              { key: 'available', labelKey: 'modules.erp.available' },
              // Себестойност на партида/сериен номер и стойност на наличността —
              // чувствителна колона, може да се скрие за складовия персонал
              { key: 'unitCost', labelKey: 'modules.erp.costPrice' },
            ],
          },
        ],
      },
      {
        key: 'goodsReceipts',
        labelKey: 'modules.warehouse.goodsReceipts',
        actions: ['view', 'create', 'edit', 'delete'],
        tables: [
          {
            key: 'goodsReceiptsList',
            labelKey: 'modules.erp.goodsReceiptsList',
            columns: [
              { key: 'receiptNumber', labelKey: 'modules.erp.receiptNumber' },
              { key: 'supplier', labelKey: 'modules.erp.supplier' },
              // Клиентът на продажбата при директна доставка (тикет #38) —
              // само изрично от ролята; без правото не се вижда и не се търси
              {
                key: 'customer',
                labelKey: 'modules.erp.customer',
                optIn: true,
              },
              { key: 'location', labelKey: 'modules.erp.location' },
              { key: 'date', labelKey: 'modules.erp.grOrderedAt' },
              { key: 'deliveredAt', labelKey: 'modules.erp.grReceivedAt' },
              // Колоната И полето „Очаквана дата на товарене“ (формата следва същото право)
              {
                key: 'expectedShipDate',
                labelKey: 'modules.erp.expectedShipDate',
                optIn: true,
              },
              // Column AND form field "Expected payment date" (support ticket
              // #7): when the supplier is planned to be paid. Opt-in per role.
              {
                key: 'expectedPaymentDate',
                labelKey: 'modules.erp.expectedPaymentDate',
                optIn: true,
              },
              { key: 'status', labelKey: 'common.status' },
            ],
          },
        ],
      },
      {
        key: 'stockTransfers',
        labelKey: 'modules.warehouse.stockTransfers',
        actions: ['view', 'create', 'edit', 'delete'],
        tables: [
          {
            key: 'stockTransfersList',
            labelKey: 'modules.warehouse.stockTransfersList',
            columns: [
              {
                key: 'transferNumber',
                labelKey: 'modules.warehouse.transferNumber',
              },
              {
                key: 'fromLocation',
                labelKey: 'modules.warehouse.fromLocation',
              },
              { key: 'toLocation', labelKey: 'modules.warehouse.toLocation' },
              { key: 'date', labelKey: 'common.date' },
              { key: 'status', labelKey: 'common.status' },
            ],
          },
        ],
      },
      {
        // Изписване към обект: стока излиза от склада към обект без продажба.
        // Без правото няма меню, няма секция „Материали" в обекта и backend-ът
        // отказва. Дава се ръчно на ролите — не е част от стандартния склад.
        key: 'siteIssues',
        labelKey: 'modules.warehouse.siteIssues.title',
        actions: ['view', 'create', 'edit', 'delete'],
      },
      {
        // Assigned equipment: stock handed to an employee to use and give
        // back. Opt-in per role, like site issues. create = hand over,
        // edit = record a return, delete = cancel a document.
        key: 'employeeIssues',
        labelKey: 'modules.warehouse.employeeIssues.title',
        actions: ['view', 'create', 'edit', 'delete'],
      },
    ],
  },
  {
    key: 'production',
    labelKey: 'modules.production.title',
    icon: 'Hammer',
    pages: [
      {
        key: 'bom',
        labelKey: 'modules.production.bom',
        actions: ['view', 'create', 'edit', 'delete'],
        tables: [
          {
            key: 'bomList',
            labelKey: 'modules.production.bomList',
            columns: [
              { key: 'name', labelKey: 'common.name' },
              { key: 'product', labelKey: 'modules.production.product' },
              {
                key: 'outputQuantity',
                labelKey: 'modules.production.outputQuantity',
              },
              { key: 'itemsCount', labelKey: 'modules.production.itemsCount' },
              { key: 'status', labelKey: 'common.status' },
            ],
          },
        ],
      },
      {
        key: 'orders',
        labelKey: 'modules.production.workOrders',
        actions: ['view', 'create', 'edit', 'delete'],
        tables: [
          {
            key: 'productionOrdersList',
            labelKey: 'modules.production.productionOrdersList',
            columns: [
              {
                key: 'orderNumber',
                labelKey: 'modules.production.orderNumber',
              },
              { key: 'product', labelKey: 'modules.production.product' },
              { key: 'bom', labelKey: 'modules.production.bom' },
              { key: 'quantity', labelKey: 'modules.production.quantity' },
              { key: 'status', labelKey: 'common.status' },
              {
                key: 'plannedStartDate',
                labelKey: 'modules.production.plannedStartDate',
              },
            ],
          },
        ],
      },
    ],
  },
  {
    key: 'hr',
    labelKey: 'modules.hr.title',
    icon: 'UserCog',
    pages: [
      {
        key: 'employees',
        labelKey: 'modules.hr.employees',
        actions: ['view', 'create', 'edit', 'delete'],
        tables: [
          {
            key: 'employeesList',
            labelKey: 'modules.hr.employeesList',
            columns: [
              { key: 'name', labelKey: 'common.name' },
              { key: 'position', labelKey: 'modules.hr.position' },
              { key: 'department', labelKey: 'modules.hr.department' },
              { key: 'email', labelKey: 'common.email' },
              { key: 'phone', labelKey: 'common.phone' },
              { key: 'startDate', labelKey: 'modules.hr.startDate' },
              { key: 'vacationDays', labelKey: 'modules.hr.vacationDays' },
              { key: 'status', labelKey: 'common.status' },
            ],
          },
        ],
      },
      {
        key: 'departments',
        labelKey: 'modules.hr.departments',
        actions: ['view', 'create', 'edit', 'delete'],
        tables: [
          {
            key: 'departmentsList',
            labelKey: 'modules.hr.departmentsList',
            columns: [
              { key: 'name', labelKey: 'common.name' },
              { key: 'manager', labelKey: 'modules.hr.manager' },
              { key: 'employeesCount', labelKey: 'modules.hr.employeesCount' },
              { key: 'status', labelKey: 'common.status' },
            ],
          },
        ],
      },
      // Длъжности с типово заплащане на час (HR > Позиции)
      {
        key: 'positions',
        labelKey: 'modules.hr.positions',
        actions: ['view', 'create', 'edit', 'delete'],
      },
      // Стандартен работен ден (начало/край/почивка) — HR > Настройки
      {
        key: 'settings',
        labelKey: 'modules.hr.settings',
        actions: ['view', 'edit'],
      },
      // "My reviews" (view only): one's own self-assessment and, for
      // managers, the assessments of their team. Opt-in per role.
      {
        key: 'myReviews',
        labelKey: 'modules.hr.myReviews',
        actions: ['view'],
      },
      // "My equipment" (view only): what the company has handed to me
      {
        key: 'myEquipment',
        labelKey: 'modules.hr.myEquipment',
        actions: ['view'],
      },
      // „Моите присъствия" (само view) — за работниците: Вход/Изход от
      // телефона и собствените дни, без достъп до чуждите записи
      {
        key: 'myAttendance',
        labelKey: 'modules.hr.myAttendance',
        actions: ['view'],
      },
      // График на смените (планиране напред по обекти) — за сервизни фирми.
      // Нова страница: никоя съществуваща роля не я получава автоматично.
      {
        key: 'schedule',
        labelKey: 'modules.hr.schedule',
        actions: ['view', 'create', 'edit', 'delete'],
      },
      // Служебни аванси (пари на служител срещу разходи по обекти) — opt-in,
      // никоя роля не го получава автоматично.
      {
        key: 'advances',
        labelKey: 'modules.hr.advances',
        actions: ['view', 'create', 'edit', 'delete'],
      },
      // Upcoming birthdays and work anniversaries (HR > Celebrations). Opt-in:
      // a birth date is personal data, no existing role gets it automatically.
      {
        key: 'celebrations',
        labelKey: 'modules.hr.celebrations',
        actions: ['view'],
      },
      // Org chart by direct manager / by department. Opt-in like the above.
      // "edit" = change who reports to whom, right on the chart.
      {
        key: 'orgChart',
        labelKey: 'modules.hr.orgChart',
        actions: ['view', 'edit'],
      },
      // Access levels on the org chart: "view" shows who sees what,
      // "edit" changes whose data a person sees. Opt-in, HR only.
      {
        key: 'accessLevels',
        labelKey: 'modules.hr.accessLevels',
        actions: ['view', 'edit'],
      },
      {
        key: 'attendance',
        labelKey: 'modules.hr.attendance',
        actions: ['view', 'create', 'edit', 'delete'],
        tables: [
          {
            key: 'attendanceList',
            labelKey: 'modules.hr.attendanceList',
            columns: [
              { key: 'employee', labelKey: 'modules.hr.employee' },
              { key: 'date', labelKey: 'common.date' },
              { key: 'checkIn', labelKey: 'modules.hr.checkIn' },
              { key: 'checkOut', labelKey: 'modules.hr.checkOut' },
              { key: 'totalHours', labelKey: 'modules.hr.totalHours' },
            ],
          },
        ],
      },
      {
        key: 'leaves',
        labelKey: 'modules.hr.leaves',
        actions: ['view', 'create', 'edit', 'delete'],
        tables: [
          {
            key: 'leavesList',
            labelKey: 'modules.hr.leavesList',
            columns: [
              { key: 'employee', labelKey: 'modules.hr.employee' },
              { key: 'type', labelKey: 'common.type' },
              { key: 'startDate', labelKey: 'modules.hr.startDate' },
              { key: 'endDate', labelKey: 'modules.hr.endDate' },
              { key: 'days', labelKey: 'modules.hr.days' },
              { key: 'status', labelKey: 'common.status' },
            ],
          },
        ],
      },
      {
        key: 'payroll',
        labelKey: 'modules.hr.payroll',
        actions: ['view', 'create', 'edit', 'delete'],
        tables: [
          {
            key: 'payrollList',
            labelKey: 'modules.hr.payrollList',
            columns: [
              { key: 'employee', labelKey: 'modules.hr.employee' },
              { key: 'period', labelKey: 'modules.hr.period' },
              { key: 'baseSalary', labelKey: 'modules.hr.baseSalary' },
              { key: 'bonuses', labelKey: 'modules.hr.bonuses' },
              { key: 'deductions', labelKey: 'modules.hr.deductions' },
              { key: 'netSalary', labelKey: 'modules.hr.netSalary' },
              { key: 'status', labelKey: 'common.status' },
            ],
          },
        ],
      },
      {
        key: 'performance',
        labelKey: 'modules.hr.performance',
        actions: ['view', 'create', 'edit', 'delete'],
        tables: [
          {
            key: 'performanceList',
            labelKey: 'modules.hr.performanceList',
            columns: [
              { key: 'employee', labelKey: 'modules.hr.employee' },
              { key: 'period', labelKey: 'modules.hr.period' },
              { key: 'rating', labelKey: 'modules.hr.rating' },
              { key: 'reviewer', labelKey: 'modules.hr.reviewer' },
              { key: 'status', labelKey: 'common.status' },
            ],
          },
        ],
      },
    ],
  },
  // Електронни трудови досиета (наредба ПМС 71/2018) — отделен модул.
  // Правата се дават през редактора на роли, вкл. „Моето досие" (myDossier,
  // само view) — включва се на ролите на служителите, когато фирмата ползва модула.
  {
    key: 'employeeRecords',
    labelKey: 'modules.employeeRecords.title',
    icon: 'FolderLock',
    pages: [
      {
        key: 'myDossier',
        labelKey: 'modules.employeeRecords.myDossier',
        actions: ['view'],
      },
      {
        key: 'dossiers',
        labelKey: 'modules.employeeRecords.dossiers',
        actions: ['view', 'create', 'edit', 'delete'],
        tables: [
          {
            key: 'employeeRecordsList',
            labelKey: 'modules.hr.employeeRecordsList',
            columns: [
              { key: 'employee', labelKey: 'modules.hr.employee' },
              { key: 'contracts', labelKey: 'modules.hr.contracts' },
              { key: 'documents', labelKey: 'modules.hr.documents' },
              { key: 'status', labelKey: 'common.status' },
            ],
          },
        ],
      },
      {
        key: 'personalData',
        labelKey: 'modules.hr.employeePersonalData',
        actions: ['view', 'edit'],
      },
      {
        key: 'submissions',
        labelKey: 'modules.employeeRecords.submissions',
        actions: ['view', 'edit'],
      },
      {
        key: 'settings',
        labelKey: 'modules.employeeRecords.settings',
        actions: ['view', 'edit'],
      },
      {
        key: 'audit',
        labelKey: 'modules.employeeRecords.audit',
        actions: ['view'],
      },
    ],
  },
  {
    key: 'warranties',
    labelKey: 'modules.warranties.title',
    icon: 'ShieldCheck',
    pages: [
      {
        key: 'templates',
        labelKey: 'modules.warranties.templates',
        actions: ['view', 'create', 'edit', 'delete'],
        tables: [
          {
            key: 'templatesList',
            labelKey: 'modules.warranties.templatesList',
            columns: [
              { key: 'name', labelKey: 'common.name' },
              { key: 'type', labelKey: 'common.type' },
              { key: 'duration', labelKey: 'modules.warranties.duration' },
              { key: 'status', labelKey: 'common.status' },
              { key: 'createdAt', labelKey: 'common.createdAt' },
            ],
          },
        ],
      },
      {
        key: 'issued',
        labelKey: 'modules.warranties.issued',
        actions: ['view', 'edit'],
        tables: [
          {
            key: 'issuedList',
            labelKey: 'modules.warranties.issuedList',
            columns: [
              {
                key: 'warrantyNumber',
                labelKey: 'modules.warranties.warrantyNumber',
              },
              { key: 'product', labelKey: 'modules.erp.product' },
              { key: 'customer', labelKey: 'modules.crm.customer' },
              { key: 'startDate', labelKey: 'modules.warranties.startDate' },
              { key: 'endDate', labelKey: 'modules.warranties.endDate' },
              { key: 'remaining', labelKey: 'modules.warranties.remaining' },
              { key: 'status', labelKey: 'common.status' },
            ],
          },
        ],
      },
    ],
  },
  {
    key: 'bi',
    labelKey: 'modules.bi.title',
    icon: 'BarChart3',
    pages: [
      {
        key: 'sales',
        labelKey: 'modules.bi.sales',
        actions: ['view'],
      },
      {
        // Приходи и разходи (P&L) — отделена от „Продажби" 2026-09-22
        key: 'profitLoss',
        labelKey: 'modules.bi.profitLoss',
        actions: ['view'],
      },
      {
        key: 'customers',
        labelKey: 'modules.bi.customers',
        actions: ['view'],
      },
      {
        key: 'products',
        labelKey: 'modules.bi.products',
        actions: ['view'],
      },
      {
        // Оборот по партньори (snapshot от Order.partnerCustomerId —
        // историята на бивши партньори се пази)
        key: 'partners',
        labelKey: 'modules.bi.partners',
        actions: ['view'],
      },
    ],
  },
  {
    key: 'tickets',
    labelKey: 'modules.tickets.title',
    icon: 'KanbanSquare',
    pages: [
      {
        key: 'allTickets',
        labelKey: 'modules.tickets.allTickets',
        actions: ['view', 'create', 'edit', 'delete'],
        tables: [
          {
            key: 'allTicketsList',
            labelKey: 'modules.tickets.allTicketsList',
            columns: [
              { key: 'ticketNumber', labelKey: 'modules.tickets.ticketNumber' },
              { key: 'subject', labelKey: 'modules.tickets.subject' },
              { key: 'requester', labelKey: 'modules.tickets.requester' },
              { key: 'priority', labelKey: 'modules.tickets.priority' },
              { key: 'status', labelKey: 'common.status' },
              { key: 'assignedTo', labelKey: 'modules.tickets.assignedTo' },
              { key: 'createdAt', labelKey: 'common.createdAt' },
            ],
          },
        ],
      },
      {
        key: 'myTickets',
        labelKey: 'modules.tickets.myTickets',
        actions: ['view', 'create', 'edit'],
        tables: [
          {
            key: 'ticketsList',
            labelKey: 'modules.tickets.ticketsList',
            columns: [
              { key: 'ticketNumber', labelKey: 'modules.tickets.ticketNumber' },
              { key: 'subject', labelKey: 'modules.tickets.subject' },
              { key: 'priority', labelKey: 'modules.tickets.priority' },
              { key: 'status', labelKey: 'common.status' },
              { key: 'assignedTo', labelKey: 'modules.tickets.assignedTo' },
              { key: 'createdAt', labelKey: 'common.createdAt' },
              { key: 'updatedAt', labelKey: 'common.updatedAt' },
            ],
          },
        ],
      },
      {
        key: 'urgent',
        labelKey: 'modules.tickets.urgent',
        actions: ['view', 'edit'],
      },
      {
        key: 'sprints',
        labelKey: 'modules.tickets.sprints',
        actions: ['view', 'create', 'edit', 'delete'],
      },
    ],
  },
  {
    key: 'communication',
    labelKey: 'modules.communication.title',
    icon: 'MessageCircle',
    pages: [
      {
        key: 'chat',
        labelKey: 'modules.communication.chat',
        actions: ['view', 'create', 'edit', 'delete'],
      },
    ],
  },
  {
    key: 'service',
    labelKey: 'modules.service.title',
    icon: 'Wrench',
    pages: [
      {
        key: 'orders',
        labelKey: 'modules.service.orders',
        actions: ['view', 'create', 'edit', 'delete'],
      },
      {
        key: 'assets',
        labelKey: 'modules.service.assets',
        actions: ['view', 'create', 'edit', 'delete'],
      },
      {
        // Maintenance contracts. Not `contracts`: that key is left in some
        // roles from a removed page and would switch this one on for them.
        key: 'maintenance',
        labelKey: 'modules.service.maintenance.title',
        actions: ['view', 'create', 'edit', 'delete'],
      },
    ],
  },
  {
    // Point of sale: ring up a sale and send it to a paired cash register.
    // A new module, so no existing role gets it automatically.
    key: 'pos',
    labelKey: 'modules.pos.title',
    icon: 'Store',
    pages: [
      {
        key: 'register',
        labelKey: 'modules.pos.register',
        actions: ['view', 'create'],
      },
    ],
  },
  {
    key: 'settings',
    labelKey: 'modules.settings.title',
    icon: 'Settings',
    pages: [
      {
        key: 'profile',
        labelKey: 'modules.settings.profile',
        actions: ['view', 'edit'],
      },
      {
        key: 'security',
        labelKey: 'modules.settings.security',
        actions: ['view', 'edit'],
      },
      {
        key: 'usersRoles',
        labelKey: 'modules.settings.usersRoles',
        actions: ['view', 'create', 'edit', 'delete'],
      },
      {
        key: 'econt',
        labelKey: 'modules.settings.shipping',
        actions: ['view', 'edit'],
      },
      {
        key: 'speedy',
        labelKey: 'modules.settings.speedy',
        actions: ['view', 'edit'],
      },
      {
        key: 'pigeon',
        labelKey: 'modules.settings.pigeon',
        actions: ['view', 'edit'],
      },
      {
        key: 'integrations',
        labelKey: 'modules.settings.integrations',
        actions: ['view', 'edit'],
      },
      {
        // Настройки > AI (Anthropic ключ на компанията) — отделно право,
        // за да пипат ключа само изрично посочени роли
        key: 'ai',
        labelKey: 'modules.settings.ai',
        actions: ['view', 'edit'],
      },
      {
        // Settings > Fiscal devices: pairing a cash register gives it access
        // to the company, so only explicitly chosen roles get this page.
        key: 'fiscalDevices',
        labelKey: 'modules.settings.fiscalDevices',
        actions: ['view', 'create', 'delete'],
      },
    ],
  },
  {
    key: 'ai',
    labelKey: 'modules.ai.title',
    icon: 'Sparkles',
    pages: [
      {
        key: 'invoiceScanning',
        labelKey: 'modules.ai.invoiceScanning',
        actions: ['view'],
      },
    ],
  },
  {
    // Казуси — клиентските тикети на фирмата (не бъркай със support = тикети към СВ Софт)
    key: 'cases',
    labelKey: 'modules.cases.title',
    icon: 'MessagesSquare',
    pages: [
      {
        key: 'cases',
        labelKey: 'modules.cases.cases',
        actions: ['view', 'create', 'edit', 'delete'],
        tables: [
          {
            key: 'casesList',
            labelKey: 'modules.cases.casesList',
            columns: [
              { key: 'caseNumber', labelKey: 'modules.cases.caseNumber' },
              { key: 'subject', labelKey: 'modules.cases.subject' },
              { key: 'customer', labelKey: 'modules.cases.customer' },
              { key: 'status', labelKey: 'common.status' },
              { key: 'priority', labelKey: 'modules.cases.priority' },
              { key: 'assignedTo', labelKey: 'modules.cases.assignedTo' },
              { key: 'createdAt', labelKey: 'common.createdAt' },
            ],
          },
        ],
      },
    ],
  },
  {
    key: 'support',
    labelKey: 'modules.support.title',
    icon: 'LifeBuoy',
    pages: [
      {
        key: 'tickets',
        labelKey: 'modules.support.tickets',
        // delete = само за СВ Софт (изтриване на тикет/прикачен файл); клиентската
        // страна няма такива endpoint-и. Без него правото не можеше да се даде изобщо.
        actions: ['view', 'create', 'edit', 'delete'],
        tables: [
          {
            key: 'ticketsList',
            labelKey: 'modules.support.ticketsList',
            columns: [
              { key: 'number', labelKey: 'modules.support.number' },
              { key: 'subject', labelKey: 'modules.support.subject' },
              { key: 'status', labelKey: 'common.status' },
              { key: 'priority', labelKey: 'modules.support.priority' },
              { key: 'createdAt', labelKey: 'common.createdAt' },
            ],
          },
        ],
      },
    ],
  },
  {
    key: 'admin',
    labelKey: 'modules.admin.title',
    icon: 'Shield',
    pages: [
      {
        key: 'companies',
        labelKey: 'modules.admin.companies',
        actions: ['view', 'create', 'edit', 'delete'],
        tables: [
          {
            key: 'companiesList',
            labelKey: 'modules.admin.companiesList',
            columns: [
              { key: 'name', labelKey: 'common.name' },
              { key: 'eik', labelKey: 'modules.admin.eik' },
              { key: 'role', labelKey: 'modules.admin.companyRole' },
              { key: 'users', labelKey: 'modules.admin.usersCount' },
              { key: 'status', labelKey: 'common.status' },
              { key: 'createdAt', labelKey: 'common.createdAt' },
            ],
          },
        ],
      },
      {
        key: 'users',
        labelKey: 'modules.admin.users',
        actions: ['view', 'create', 'edit', 'delete'],
        tables: [
          {
            key: 'usersList',
            labelKey: 'modules.admin.usersList',
            columns: [
              { key: 'name', labelKey: 'common.name' },
              { key: 'email', labelKey: 'common.email' },
              { key: 'companies', labelKey: 'modules.admin.companies' },
              { key: 'status', labelKey: 'common.status' },
              { key: 'createdAt', labelKey: 'common.createdAt' },
            ],
          },
        ],
      },
      {
        key: 'roles',
        labelKey: 'modules.admin.roles',
        actions: ['view', 'create', 'edit', 'delete'],
        tables: [
          {
            key: 'rolesList',
            labelKey: 'modules.admin.rolesList',
            columns: [
              { key: 'name', labelKey: 'common.name' },
              { key: 'description', labelKey: 'modules.admin.roleDescription' },
              { key: 'usersCount', labelKey: 'modules.admin.usersCount' },
              { key: 'isDefault', labelKey: 'modules.admin.defaultRole' },
            ],
          },
        ],
      },
      {
        key: 'companyPlans',
        labelKey: 'modules.admin.companyPlans',
        actions: ['view', 'create', 'edit', 'delete'],
        tables: [
          {
            key: 'companyPlansList',
            labelKey: 'modules.admin.companyPlansList',
            columns: [
              { key: 'name', labelKey: 'common.name' },
              { key: 'company', labelKey: 'common.company' },
              { key: 'amount', labelKey: 'modules.admin.amount' },
              { key: 'billingCycle', labelKey: 'modules.admin.billingCycle' },
              { key: 'status', labelKey: 'common.status' },
              {
                key: 'nextInvoiceDate',
                labelKey: 'modules.admin.nextInvoiceDate',
              },
            ],
          },
        ],
      },
      {
        key: 'demoRequests',
        labelKey: 'modules.admin.demoRequests',
        actions: ['view', 'edit', 'delete'],
        tables: [
          {
            key: 'demoRequestsList',
            labelKey: 'modules.admin.demoRequestsList',
            columns: [
              { key: 'name', labelKey: 'common.name' },
              { key: 'email', labelKey: 'common.email' },
              { key: 'company', labelKey: 'common.company' },
              { key: 'status', labelKey: 'common.status' },
              { key: 'createdAt', labelKey: 'common.createdAt' },
            ],
          },
        ],
      },
      {
        key: 'analytics',
        labelKey: 'modules.admin.analytics',
        actions: ['view', 'edit'],
      },
      {
        key: 'metaPixel',
        labelKey: 'modules.admin.metaPixel',
        actions: ['view', 'edit'],
      },
      {
        key: 'seo',
        labelKey: 'modules.admin.seo.title',
        actions: ['view', 'edit'],
      },
      {
        key: 'sessionReplay',
        labelKey: 'modules.admin.sessionReplay.title',
        actions: ['view', 'edit'],
      },
    ],
  },
  {
    key: 'accountant',
    labelKey: 'modules.accountant.title',
    icon: 'Calculator',
    pages: [
      {
        key: 'income',
        labelKey: 'modules.accountant.income',
        actions: ['view', 'edit'],
      },
      {
        key: 'expenses',
        labelKey: 'modules.accountant.expenses',
        actions: ['view'],
      },
      {
        key: 'bankStatements',
        labelKey: 'modules.accountant.bankStatements',
        actions: ['view', 'create', 'delete'],
      },
      {
        key: 'settings',
        labelKey: 'modules.accountant.settings',
        actions: ['view', 'edit'],
      },
    ],
  },
];

// Функция за създаване на празни (без права) permissions
export function createEmptyPermissions(): RolePermissions {
  const permissions: RolePermissions = { modules: {} };

  for (const module of PERMISSIONS_CONFIG) {
    permissions.modules[module.key] = {
      enabled: false,
      pages: {},
    };

    for (const page of module.pages) {
      permissions.modules[module.key].pages[page.key] = {
        enabled: false,
        actions: {
          view: false,
          create: false,
          edit: false,
          delete: false,
        },
      };

      if (page.tables) {
        permissions.modules[module.key].pages[page.key].tables = {};
        for (const table of page.tables) {
          permissions.modules[module.key].pages[page.key].tables![table.key] = {
            enabled: false,
            columns: [],
          };
        }
      }
    }
  }

  return permissions;
}

// Функция за създаване на пълни (всички права) permissions
export function createFullPermissions(): RolePermissions {
  const permissions: RolePermissions = { modules: {} };

  for (const module of PERMISSIONS_CONFIG) {
    permissions.modules[module.key] = {
      enabled: true,
      pages: {},
    };

    for (const page of module.pages) {
      permissions.modules[module.key].pages[page.key] = {
        enabled: true,
        actions: {
          view: page.actions.includes('view'),
          create: page.actions.includes('create'),
          edit: page.actions.includes('edit'),
          delete: page.actions.includes('delete'),
        },
      };

      if (page.tables) {
        permissions.modules[module.key].pages[page.key].tables = {};
        for (const table of page.tables) {
          permissions.modules[module.key].pages[page.key].tables![table.key] = {
            enabled: true,
            columns: table.columns.map((col) => col.key),
          };
        }
      }
    }
  }

  return permissions;
}

// Нормализира permissions спрямо текущия конфиг.
// Попълва липсващи модули, страници, таблици и колони от конфига,
// без да променя вече зададени стойности.
export function normalizePermissions(
  permissions: RolePermissions,
): RolePermissions {
  if (!permissions || !permissions.modules) {
    return permissions;
  }

  for (const module of PERMISSIONS_CONFIG) {
    const mod = permissions.modules[module.key];
    if (!mod) continue;

    for (const page of module.pages) {
      const pg = mod.pages?.[page.key];
      if (!pg) continue;

      if (page.tables) {
        if (!pg.tables) {
          pg.tables = {};
        }
        for (const table of page.tables) {
          if (!pg.tables[table.key]) {
            // Таблицата липсва — добавяме я с всички колони видими
            pg.tables[table.key] = {
              enabled: true,
              columns: table.columns
                .filter((col) => !col.optIn)
                .map((col) => col.key),
            };
          } else {
            // Таблицата съществува, но конфигът може да е получил нови
            // колони от последното запазване на ролята. Добавяме липсващите,
            // за да не "изчезват" нови UI колони при стари роли.
            const stored = pg.tables[table.key].columns || [];
            const missing = table.columns
              .filter((col) => !col.optIn && !col.newRolesOnly)
              .map((col) => col.key)
              .filter((key) => !stored.includes(key));
            if (missing.length > 0) {
              pg.tables[table.key].columns = [...stored, ...missing];
            }
          }
        }
      }
    }
  }

  return permissions;
}

// Функция за премахване на admin модула от permissions
// Използва се за клиентски компании, които не трябва да имат достъп до admin модула
export function stripAdminModuleFromPermissions(
  permissions: RolePermissions,
): RolePermissions {
  if (!permissions || !permissions.modules) {
    return permissions;
  }

  const stripped: RolePermissions = {
    modules: { ...permissions.modules },
  };

  // Премахване на admin модула
  delete stripped.modules['admin'];

  return stripped;
}
