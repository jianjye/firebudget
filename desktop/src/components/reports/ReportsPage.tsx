import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { ArrowLeftRight, Wallet, LineChart } from 'lucide-react'
import { MultiMonthSelector } from '@/components/budget/MultiMonthSelector'
import { CashFlowReport } from './CashFlowReport'
import { NetWorthReport } from './NetWorthReport'
import { AccountBalancesReport } from './AccountBalancesReport'

type ReportType = 'cash-flow' | 'net-worth' | 'account-balances'

interface ReportTab {
  id: ReportType
  label: string
  icon: React.ReactNode
  description: string
}

const reportTabs: ReportTab[] = [
  {
    id: 'cash-flow',
    label: 'Cash Flow',
    icon: <ArrowLeftRight className="w-4 h-4" />,
    description: 'Income vs expenses'
  },
  {
    id: 'net-worth',
    label: 'Net Worth',
    icon: <Wallet className="w-4 h-4" />,
    description: 'Assets vs liabilities'
  },
  {
    id: 'account-balances',
    label: 'Account History',
    icon: <LineChart className="w-4 h-4" />,
    description: 'Balance over time'
  }
]

export function ReportsPage() {
  const [activeReport, setActiveReport] = useState<ReportType>('cash-flow')

  // Date range state - default to current month
  const today = new Date()
  const [selectedYear, setSelectedYear] = useState(today.getFullYear())
  const [selectedMonth, setSelectedMonth] = useState(today.getMonth() + 1)

  const handleMonthChange = (year: number, month: number) => {
    setSelectedYear(year)
    setSelectedMonth(month)
  }

  const renderReport = () => {
    switch (activeReport) {
      case 'cash-flow':
        return <CashFlowReport year={selectedYear} month={selectedMonth} />
      case 'net-worth':
        return <NetWorthReport year={selectedYear} month={selectedMonth} />
      case 'account-balances':
        return <AccountBalancesReport year={selectedYear} month={selectedMonth} />
      default:
        return null
    }
  }

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="page-header px-6 pt-5 pb-4">
        <div className="flex justify-between items-center mb-4">
          <div>
            <h1 className="text-2xl font-semibold text-slate-50 tracking-tight" style={{ fontFamily: 'Outfit Variable, Outfit, system-ui, sans-serif' }}>Reports</h1>
            <p className="text-sm text-slate-400 mt-1">Insights into your spending and finances</p>
          </div>
          <MultiMonthSelector
            selectedYear={selectedYear}
            selectedMonth={selectedMonth}
            monthView={1}
            onChange={handleMonthChange}
            onMonthViewChange={() => {}}
            showViewSelector={false}
          />
        </div>

        {/* Report Tabs */}
        <div className="border-t border-slate-800 pt-4">
          <div className="flex gap-2 overflow-x-auto md:overflow-visible md:flex-wrap">
            {reportTabs.map((tab) => (
              <Button
                key={tab.id}
                variant={activeReport === tab.id ? "default" : "ghost"}
                size="sm"
                onClick={() => setActiveReport(tab.id)}
                className={`flex items-center gap-2 px-3 md:px-4 py-2 h-auto transition-all duration-200 whitespace-nowrap flex-shrink-0 ${
                  activeReport === tab.id
                    ? 'bg-purple-700 text-white shadow-lg hover:bg-purple-600'
                    : 'text-slate-300 hover:text-slate-200 hover:bg-slate-800'
                }`}
              >
                {tab.icon}
                <span className="font-medium text-xs md:text-sm">{tab.label}</span>
              </Button>
            ))}
          </div>
        </div>
      </div>

      {/* Report Content */}
      <div>
        {renderReport()}
      </div>
    </div>
  )
}
