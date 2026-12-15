import React, { useState, useEffect, useRef } from 'react';
import { 
  Candle, 
  CurrencyPair, 
  Signal, 
  TimeFrame 
} from '../types/signal';
import { computeIndicators, calculateRSI } from '../utils/technicalAnalysis';
import { playWarningAudioAlert } from '../utils/audioAlert';
import { 
  ArrowUpRight, 
  ArrowDownRight, 
  Clock, 
  Sparkles, 
  Bot, 
  Activity,
  Timer,
  TrendingUp,
  TrendingDown,
  Layers,
  Pencil,
  Trash2,
  BellRing,
  Bell,
  Check,
  Plus,
  X,
  Radio,
  BarChart3,
  Zap,
  AlertTriangle,
  Download,
  FileText
} from 'lucide-react';

interface DrawnLine {
  id: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color: string;
  createdAt?: number;
}

interface CandleChartProps {
  pair: CurrencyPair;
  timeframe: TimeFrame;
  candles: Candle[];
  signal?: Signal | null;
  onPairChange: (pairId: string) => void;
  allPairs: CurrencyPair[];
  onOpenIqModal?: () => void;
  iqConnected?: boolean;
  onOpenBacktest?: (signal: Signal) => void;
}

// Optimized Memoized Layer for User Trend Lines to avoid re-renders during live price ticks
interface DrawnLinesLayerProps {
  drawnLines: DrawnLine[];
  activeLine: { x1: number; y1: number; x2: number; y2: number } | null;
  drawingColor: string;
}

const DrawnLinesLayer = React.memo<DrawnLinesLayerProps>(
  ({ drawnLines, activeLine, drawingColor }) => {
    return (
      <g id="drawn-lines-layer">
        {drawnLines.map((line) => (
          <line
            key={line.id}
            x1={line.x1}
            y1={line.y1}
            x2={line.x2}
            y2={line.y2}
            stroke={line.color}
            strokeWidth="2.5"
            strokeLinecap="round"
          />
        ))}

        {activeLine && (
          <line
            x1={activeLine.x1}
            y1={activeLine.y1}
            x2={activeLine.x2}
            y2={activeLine.y2}
            stroke={drawingColor}
            strokeWidth="2"
            strokeDasharray="3 3"
            strokeLinecap="round"
          />
        )}
      </g>
    );
  },
  (prevProps, nextProps) => {
    return (
      prevProps.drawnLines === nextProps.drawnLines &&
      prevProps.activeLine === nextProps.activeLine &&
      prevProps.drawingColor === nextProps.drawingColor
    );
  }
);
DrawnLinesLayer.displayName = 'DrawnLinesLayer';

export const CandleChart: React.FC<CandleChartProps> = ({
  pair,
  timeframe,
  candles,
  signal,
  onPairChange,
  allPairs,
  onOpenIqModal,
  iqConnected = false,
  onOpenBacktest,
}) => {
  const [showIndicators, setShowIndicators] = useState<boolean>(true);
  const [showMovingAverages, setShowMovingAverages] = useState<boolean>(true);
  const [showVolumeHistogram, setShowVolumeHistogram] = useState<boolean>(true);

  // Lazy Loading & Observer state
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [isChartVisible, setIsChartVisible] = useState<boolean>(true);

  useEffect(() => {
    if (!containerRef.current || typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          setIsChartVisible(entry.isIntersecting);
        });
      },
      { threshold: 0.05 }
    );

    observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, []);

  // Interactive Drawing Mode States
  const [isDrawingMode, setIsDrawingMode] = useState<boolean>(false);
  const [drawingColor, setDrawingColor] = useState<string>('#facc15'); // default yellow
  const [drawnLines, setDrawnLines] = useState<DrawnLine[]>([]);
  const [activeLine, setActiveLine] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
  const [lastCleanedCount, setLastCleanedCount] = useState<number>(0);
  const svgRef = useRef<SVGSVGElement | null>(null);

  // Auto-Cleanup / Garbage Collection mechanism for trendlines (>10 minutes inactivity)
  useEffect(() => {
    if (drawnLines.length === 0) return;

    const interval = setInterval(() => {
      const TEN_MINUTES_MS = 10 * 60 * 1000;
      const now = Date.now();
      setDrawnLines((prev) => {
        const activeLines = prev.filter((line) => now - (line.createdAt || now) < TEN_MINUTES_MS);
        if (activeLines.length !== prev.length) {
          setLastCleanedCount(prev.length - activeLines.length);
          setTimeout(() => setLastCleanedCount(0), 4000);
        }
        return activeLines;
      });
    }, 10000); // Check every 10 seconds

    return () => clearInterval(interval);
  }, [drawnLines.length]);

  // Custom Price Alert States
  const [alertEnabled, setAlertEnabled] = useState<boolean>(false);
  const [alertTargetPrice, setAlertTargetPrice] = useState<number | null>(null);
  const [showAlertConfig, setShowAlertConfig] = useState<boolean>(false);
  const [alertInputValue, setAlertInputValue] = useState<string>('');
  const [isAlertTriggered, setIsAlertTriggered] = useState<boolean>(false);

  const lastCandle = candles[candles.length - 1];
  const currentPrice = lastCandle ? lastCandle.close : pair.currentPrice;

  // Price Alert Trigger Check
  useEffect(() => {
    if (alertEnabled && alertTargetPrice && currentPrice) {
      // Check if price is within narrow threshold or crossed
      const diff = Math.abs(currentPrice - alertTargetPrice);
      if (diff <= 0.00015 && !isAlertTriggered) {
        setIsAlertTriggered(true);
        playWarningAudioAlert();

        if ('Notification' in window && Notification.permission === 'granted') {
          new Notification(`🔔 ALERTA DE PREÇO ALCANÇADO!`, {
            body: `${pair.symbol}: Preço atingiu a meta de ${alertTargetPrice.toFixed(5)}!`,
            icon: '/favicon.ico',
          });
        }

        const timeout = setTimeout(() => {
          setIsAlertTriggered(false);
        }, 5000);
        return () => clearTimeout(timeout);
      }
    }
  }, [currentPrice, alertEnabled, alertTargetPrice, pair.symbol, isAlertTriggered]);

  const indicators = computeIndicators(candles);

  // Calculate Candle SVG scales
  const chartHeight = 200;
  const chartWidth = 500;
  const padding = 25;

  const prices = candles.flatMap(c => [c.high, c.low]);
  if (showIndicators) {
    prices.push(indicators.bollinger.upper, indicators.bollinger.lower);
  }
  if (alertEnabled && alertTargetPrice) {
    prices.push(alertTargetPrice);
  }
  const minPrice = Math.min(...prices) * 0.9995;
  const maxPrice = Math.max(...prices) * 1.0005;
  const priceRange = (maxPrice - minPrice) || 0.001;

  const getY = (val: number) => {
    return chartHeight - padding - ((val - minPrice) / priceRange) * (chartHeight - 2 * padding);
  };

  const candleCount = candles.length;
  const stepX = (chartWidth - 2 * padding) / Math.max(1, candleCount - 1);

  // Helper to convert Mouse Event to SVG ViewBox Coordinates
  const getSVGCoords = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!svgRef.current) return { x: 0, y: 0 };
    const rect = svgRef.current.getBoundingClientRect();
    const scaleX = chartWidth / rect.width;
    const scaleY = chartHeight / rect.height;
    const x = (e.clientX - rect.left) * scaleX;
    const y = (e.clientY - rect.top) * scaleY;
    return { x, y };
  };

  // Helper to convert Touch Event to SVG ViewBox Coordinates
  const getSVGTouchCoords = (e: React.TouchEvent<SVGSVGElement>) => {
    if (!svgRef.current || e.touches.length === 0) return { x: 0, y: 0 };
    const rect = svgRef.current.getBoundingClientRect();
    const scaleX = chartWidth / rect.width;
    const scaleY = chartHeight / rect.height;
    const touch = e.touches[0];
    const x = (touch.clientX - rect.left) * scaleX;
    const y = (touch.clientY - rect.top) * scaleY;
    return { x, y };
  };

  const handleMouseDown = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!isDrawingMode) return;
    const { x, y } = getSVGCoords(e);
    setActiveLine({ x1: x, y1: y, x2: x, y2: y });
  };

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!isDrawingMode || !activeLine) return;
    const { x, y } = getSVGCoords(e);
    setActiveLine((prev) => (prev ? { ...prev, x2: x, y2: y } : null));
  };

  const handleMouseUp = () => {
    if (!isDrawingMode || !activeLine) return;
    const distance = Math.hypot(activeLine.x2 - activeLine.x1, activeLine.y2 - activeLine.y1);
    if (distance > 4) {
      setDrawnLines((prev) => [
        ...prev,
        {
          id: Date.now().toString(),
          x1: activeLine.x1,
          y1: activeLine.y1,
          x2: activeLine.x2,
          y2: activeLine.y2,
          color: drawingColor,
          createdAt: Date.now(),
        },
      ]);
    }
    setActiveLine(null);
  };

  // Touch Screen Event Handlers for Mobile Drawing Mode
  const handleTouchStart = (e: React.TouchEvent<SVGSVGElement>) => {
    if (!isDrawingMode) return;
    if (e.cancelable) e.preventDefault();
    const { x, y } = getSVGTouchCoords(e);
    setActiveLine({ x1: x, y1: y, x2: x, y2: y });
  };

  const handleTouchMove = (e: React.TouchEvent<SVGSVGElement>) => {
    if (!isDrawingMode || !activeLine) return;
    if (e.cancelable) e.preventDefault();
    const { x, y } = getSVGTouchCoords(e);
    setActiveLine((prev) => (prev ? { ...prev, x2: x, y2: y } : null));
  };

  const handleTouchEnd = (e: React.TouchEvent<SVGSVGElement>) => {
    if (!isDrawingMode || !activeLine) return;
    handleMouseUp();
  };

  const handleSetAlert = (target: number) => {
    setAlertTargetPrice(target);
    setAlertEnabled(true);
    setShowAlertConfig(false);
  };

  // Export Technical Analysis Data to File (JSON)
  const handleExportAnalysis = () => {
    const analysisData = {
      pair: {
        id: pair.id,
        symbol: pair.symbol,
        marketType: pair.marketType,
        payout: pair.payout,
        currentPrice,
      },
      timeframe,
      trendStatus,
      indicators: {
        rsi: indicators.rsi,
        ema9: indicators.ema9,
        sma20: indicators.sma20,
        support: indicators.support,
        resistance: indicators.resistance,
        bollingerUpper: indicators.bollinger.upper,
        bollingerLower: indicators.bollinger.lower,
        patternName: indicators.patternName,
      },
      customDrawnLines: drawnLines.map(line => ({
        id: line.id,
        x1: line.x1,
        y1: line.y1,
        x2: line.x2,
        y2: line.y2,
        color: line.color,
        createdAt: new Date(line.createdAt || Date.now()).toISOString(),
      })),
      priceAlert: alertEnabled && alertTargetPrice ? {
        targetPrice: alertTargetPrice,
        triggered: isAlertTriggered,
      } : null,
      signalConfirmed: signal ? {
        id: signal.id,
        action: signal.action,
        confluenceScore: signal.confluenceScore,
        entryTime: signal.entryTime,
      } : null,
      exportedAt: new Date().toISOString(),
    };

    const jsonString = JSON.stringify(analysisData, null, 2);
    const blob = new Blob([jsonString], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    const cleanPairName = pair.symbol.replace('/', '-');
    link.download = `analise_tecnica_${cleanPairName}_${timeframe}_${Date.now()}.json`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  // Indicator points for rendering SVG paths
  const emaPoints = candles.map((_, i) => {
    const slice = candles.slice(0, i + 1);
    const ind = computeIndicators(slice);
    const x = padding + i * stepX;
    const y = getY(ind.ema9);
    return `${x},${y}`;
  }).join(' ');

  const smaPoints = candles.map((_, i) => {
    const slice = candles.slice(0, i + 1);
    const ind = computeIndicators(slice);
    const x = padding + i * stepX;
    const y = getY(ind.sma20);
    return `${x},${y}`;
  }).join(' ');

  const bollingerUpperPoints = candles.map((_, i) => {
    const slice = candles.slice(0, i + 1);
    const ind = computeIndicators(slice);
    const x = padding + i * stepX;
    const y = getY(ind.bollinger.upper);
    return `${x},${y}`;
  }).join(' ');

  const bollingerLowerPoints = candles.map((_, i) => {
    const slice = candles.slice(0, i + 1);
    const ind = computeIndicators(slice);
    const x = padding + i * stepX;
    const y = getY(ind.bollinger.lower);
    return `${x},${y}`;
  }).join(' ');

  // Compute real-time RSI series for sub-chart
  const rsiHeight = 70;
  const rsiPadding = 12;
  const rsiValues = candles.map((_, i) => calculateRSI(candles.slice(0, Math.max(1, i + 1))));
  
  const getRsiY = (rsiVal: number) => {
    const clamped = Math.min(100, Math.max(0, rsiVal));
    return rsiHeight - rsiPadding - (clamped / 100) * (rsiHeight - 2 * rsiPadding);
  };

  const rsiPolylinePoints = rsiValues.map((val, i) => {
    const x = padding + i * stepX;
    const y = getRsiY(val);
    return `${x},${y}`;
  }).join(' ');

  const currentRsi = indicators.rsi;
  const isRsiOversold = currentRsi <= 35;
  const isRsiOverbought = currentRsi >= 65;

  const isEntryImminent = false;
  const isExactEntryNow = false;

  // Compute Volume Histogram scale
  const volHeight = 45;
  const volPadding = 6;
  const maxVol = Math.max(...candles.map((c) => c.volume || 1000), 100);
  const getVolYHeight = (vol: number) => {
    return Math.max(2, (vol / maxVol) * (volHeight - 2 * volPadding));
  };
  const currentVolume = lastCandle ? (lastCandle.volume || 1200) : 1000;

  // Moving Averages Trend calculation
  const lastEma9 = indicators.ema9;
  const lastSma20 = indicators.sma20;
  let trendStatus: 'BULLISH' | 'BEARISH' | 'NEUTRAL' = 'NEUTRAL';
  const trendDiffPercent = Math.abs(lastEma9 - lastSma20) / lastSma20;
  if (trendDiffPercent < 0.00003) {
    trendStatus = 'NEUTRAL';
  } else if (lastEma9 > lastSma20) {
    trendStatus = 'BULLISH';
  } else {
    trendStatus = 'BEARISH';
  }

  // Smooth Pulse animation state for Bullish/Bearish status badge
  const [isStatusPulsing, setIsStatusPulsing] = useState<boolean>(false);
  const prevTrendStatusRef = useRef<string>(trendStatus);

  useEffect(() => {
    if (prevTrendStatusRef.current !== trendStatus || signal) {
      prevTrendStatusRef.current = trendStatus;
      setIsStatusPulsing(true);
      const timer = setTimeout(() => setIsStatusPulsing(false), 3500);
      return () => clearTimeout(timer);
    }
  }, [trendStatus, signal?.id]);

  return (
    <div 
      ref={containerRef}
      className={`bg-slate-900 border rounded-2xl overflow-hidden shadow-xl flex flex-col justify-between transition-all duration-300 ${
        isAlertTriggered 
          ? 'border-amber-400 ring-4 ring-amber-500/30 animate-pulse shadow-amber-500/20' 
          : 'border-slate-800'
      }`}
    >
      
      {/* Chart Header Bar */}
      <div className="bg-slate-850 p-3 border-b border-slate-800 flex items-center justify-between gap-2 overflow-x-auto no-scrollbar whitespace-nowrap">
        <div className="flex items-center gap-2 shrink-0">
          {/* Pair Selector dropdown */}
          <select
            value={pair.id}
            onChange={(e) => onPairChange(e.target.value)}
            className="bg-slate-800 border border-slate-700 text-white font-extrabold text-xs sm:text-sm rounded-lg px-2.5 py-1 focus:outline-none focus:border-amber-500 cursor-pointer"
          >
            {allPairs.map((p) => (
              <option key={p.id} value={p.id}>
                {p.symbol} ({p.marketType}) - Payout {p.payout}%
              </option>
            ))}
          </select>

          <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wide ${
            pair.marketType === 'OTC' ? 'bg-amber-500/10 text-amber-400 border border-amber-500/30' : 'bg-blue-500/10 text-blue-400 border border-blue-500/30'
          }`}>
            {pair.marketType}
          </span>

          {/* Color-Coded Status Badge based on SMA 20 & EMA 9 Trend Direction with Smooth Pulse Effect */}
          <div className={`px-2.5 py-1 rounded-xl font-black text-xs flex items-center gap-1.5 border shadow-md transition-all duration-300 ${
            trendStatus === 'BULLISH'
              ? `bg-emerald-500 text-slate-950 border-emerald-400 shadow-emerald-500/20 ${isStatusPulsing ? 'animate-pulse scale-105 ring-2 ring-emerald-400/50 shadow-emerald-400/50' : ''}`
              : trendStatus === 'BEARISH'
              ? `bg-rose-500 text-white border-rose-400 shadow-rose-500/20 ${isStatusPulsing ? 'animate-pulse scale-105 ring-2 ring-rose-400/50 shadow-rose-400/50' : ''}`
              : 'bg-slate-700 text-slate-200 border-slate-600'
          }`}>
            {trendStatus === 'BULLISH' ? (
              <>
                <TrendingUp className="w-3.5 h-3.5 stroke-[3]" />
                <span>BULLISH (ALTA)</span>
              </>
            ) : trendStatus === 'BEARISH' ? (
              <>
                <TrendingDown className="w-3.5 h-3.5 stroke-[3]" />
                <span>BEARISH (BAIXA)</span>
              </>
            ) : (
              <>
                <Activity className="w-3.5 h-3.5" />
                <span>NEUTRAL (NEUTRO)</span>
              </>
            )}
          </div>
        </div>

        {/* Live Price & Alert Toggle & Export Button */}
        <div className="flex items-center gap-2.5 text-xs shrink-0">
          
          {/* Export Technical Analysis Data Button */}
          <button
            onClick={handleExportAnalysis}
            className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-750 text-slate-200 border border-slate-700 hover:border-slate-600 transition-all text-xs font-bold cursor-pointer"
            title="Exportar dados técnicos e linhas para arquivo JSON local"
          >
            <Download className="w-3.5 h-3.5 text-emerald-400" />
            <span className="hidden sm:inline">Exportar</span>
          </button>

          {/* Custom Price Alert Toggle Button */}
          <div className="relative">
            <button
              onClick={() => {
                setShowAlertConfig(!showAlertConfig);
                setAlertInputValue(currentPrice.toFixed(5));
              }}
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-bold transition-all ${
                alertEnabled 
                  ? 'bg-amber-500/20 border-amber-500/50 text-amber-300' 
                  : 'bg-slate-800 border-slate-700 text-slate-300 hover:text-white hover:bg-slate-750'
              }`}
              title="Configurar Alerta de Preço Customizado"
            >
              <BellRing className={`w-3.5 h-3.5 ${alertEnabled ? 'text-amber-400 animate-bounce-short' : ''}`} />
              <span className="hidden sm:inline">
                {alertEnabled && alertTargetPrice ? alertTargetPrice.toFixed(5) : 'Alerta'}
              </span>
            </button>

            {/* Price Alert Popup Tool */}
            {showAlertConfig && (
              <div className="absolute right-0 top-9 z-40 bg-slate-900 border border-slate-700 rounded-xl p-3 shadow-2xl w-64 space-y-2 text-white animate-in fade-in zoom-in-95">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-amber-400 flex items-center gap-1">
                    <BellRing className="w-3.5 h-3.5" /> Alerta de Preço
                  </span>
                  <button onClick={() => setShowAlertConfig(false)} className="text-slate-400 hover:text-white">
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="space-y-1">
                  <label className="text-[10px] text-slate-400 block">Definir Preço Alvo:</label>
                  <div className="flex gap-2">
                    <input
                      type="number"
                      step="0.00001"
                      value={alertInputValue}
                      onChange={(e) => setAlertInputValue(e.target.value)}
                      className="bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-xs font-mono font-bold w-full text-white focus:outline-none focus:border-amber-500"
                    />
                    <button
                      onClick={() => {
                        const val = parseFloat(alertInputValue);
                        if (!isNaN(val)) handleSetAlert(val);
                      }}
                      className="bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold px-3 py-1 rounded-lg text-xs"
                    >
                      OK
                    </button>
                  </div>
                </div>

                {/* Quick Presets */}
                <div className="flex gap-1 pt-1 border-t border-slate-800 text-[10px]">
                  <button
                    onClick={() => handleSetAlert(Number((currentPrice + 0.00030).toFixed(5)))}
                    className="flex-1 bg-slate-800 hover:bg-slate-700 text-slate-300 py-1 rounded text-center font-mono"
                  >
                    +30 pips
                  </button>
                  <button
                    onClick={() => handleSetAlert(Number((currentPrice - 0.00030).toFixed(5)))}
                    className="flex-1 bg-slate-800 hover:bg-slate-700 text-slate-300 py-1 rounded text-center font-mono"
                  >
                    -30 pips
                  </button>
                  {alertEnabled && (
                    <button
                      onClick={() => {
                        setAlertEnabled(false);
                        setAlertTargetPrice(null);
                        setShowAlertConfig(false);
                      }}
                      className="bg-rose-500/20 text-rose-400 hover:bg-rose-500/30 px-2 py-1 rounded font-bold"
                    >
                      Limpar
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          <div className="text-right">
            <span className="text-[10px] text-slate-400 block">Preço Atual</span>
            <span className="font-mono font-bold text-white text-sm sm:text-base">
              {currentPrice.toFixed(5)}
            </span>
          </div>

        </div>
      </div>

      {/* Main Candlestick Visualizer Area */}
      <div className="relative p-2 bg-slate-950 flex-1">
        
        {/* Controls Toolbar: Indicators toggle, Timeframe & Interactive Drawing Mode */}
        <div className="absolute top-3 left-3 z-30 flex items-center gap-1.5 overflow-x-auto no-scrollbar whitespace-nowrap max-w-[85%] sm:max-w-none pr-2">
          
          <button
            onClick={() => setShowIndicators(!showIndicators)}
            className={`text-[10px] font-bold px-2 py-1 rounded border transition-colors ${
              showIndicators ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30' : 'bg-slate-800 text-slate-400 border-slate-700'
            }`}
          >
            Indicadores {showIndicators ? 'ON' : 'OFF'}
          </button>

          {/* Moving Averages (SMA20 / EMA9) Toggle */}
          <button
            onClick={() => setShowMovingAverages(!showMovingAverages)}
            className={`flex items-center gap-1 text-[10px] font-bold px-2 py-1 rounded border transition-all ${
              showMovingAverages 
                ? 'bg-sky-500/20 text-sky-300 border-sky-500/40 shadow-sm' 
                : 'bg-slate-800 text-slate-400 border-slate-700'
            }`}
            title="Exibir/Ocultar Médias Móveis (SMA 20 e EMA 9) sobre os candles"
          >
            <div className="flex items-center gap-0.5">
              <span className="w-1.5 h-1.5 rounded-full bg-sky-400"></span>
              <span className="w-1.5 h-1.5 rounded-full bg-amber-400"></span>
            </div>
            <span>Médias (EMA9/SMA20)</span>
          </button>

          {/* Volume Histogram Toggle */}
          <button
            onClick={() => setShowVolumeHistogram(!showVolumeHistogram)}
            className={`flex items-center gap-1 text-[10px] font-bold px-2 py-1 rounded border transition-all ${
              showVolumeHistogram 
                ? 'bg-teal-500/20 text-teal-300 border-teal-500/40' 
                : 'bg-slate-800 text-slate-400 border-slate-700'
            }`}
            title="Exibir/Ocultar Histograma de Volume de Negociação"
          >
            <BarChart3 className="w-3 h-3 text-teal-400" />
            <span>Volume</span>
          </button>

          {/* Drawing Mode Toggle Button */}
          <button
            onClick={() => setIsDrawingMode(!isDrawingMode)}
            className={`flex items-center gap-1 text-[10px] font-bold px-2.5 py-1 rounded border transition-all ${
              isDrawingMode 
                ? 'bg-amber-500 text-slate-950 border-amber-400 shadow-md shadow-amber-500/20' 
                : 'bg-slate-850 text-slate-300 border-slate-700 hover:bg-slate-800'
            }`}
            title="Clique para desenhar linhas de tendência no gráfico (Suporta Touch/Toque)"
          >
            <Pencil className="w-3 h-3" />
            <span>{isDrawingMode ? 'Desenho Touch' : 'Desenhar'}</span>
          </button>

          {/* Auto-Cleanup Garbage Collection Badge Indicator */}
          <span className="text-[9px] font-bold text-slate-400 bg-slate-900/90 border border-slate-800 px-2 py-0.5 rounded flex items-center gap-1" title="Garbage Collection: Remove automaticamente linhas inativas após 10 minutos">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-ping"></span>
            <span>Limpeza Auto (10m)</span>
            {lastCleanedCount > 0 && (
              <span className="text-amber-400 font-extrabold animate-bounce">
                (-{lastCleanedCount})
              </span>
            )}
          </span>

          {/* Color palette selector & Clear lines button when drawing active or lines exist */}
          {(isDrawingMode || drawnLines.length > 0) && (
            <div className="flex items-center gap-1 bg-slate-900/90 border border-slate-800 px-1.5 py-0.5 rounded-lg">
              {['#facc15', '#38bdf8', '#f43f5e', '#10b981'].map((c) => (
                <button
                  key={c}
                  onClick={() => setDrawingColor(c)}
                  style={{ backgroundColor: c }}
                  className={`w-3.5 h-3.5 rounded-full transition-transform ${
                    drawingColor === c ? 'scale-125 ring-2 ring-white' : 'opacity-70 hover:opacity-100'
                  }`}
                />
              ))}

              {drawnLines.length > 0 && (
                <button
                  onClick={() => setDrawnLines([])}
                  className="ml-1 text-slate-400 hover:text-rose-400 p-0.5"
                  title="Limpar linhas desenhadas"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}

          <span className="text-[10px] text-slate-400 font-mono bg-slate-900 px-2 py-0.5 rounded border border-slate-800">
            TF: {timeframe}
          </span>
        </div>

        {/* Spot Real-Time Status Badge */}
        <div className="absolute top-3 right-3 z-20 px-3 py-1.5 rounded-xl border flex items-center gap-2 shadow-xl bg-slate-900/90 border-amber-500/30 text-amber-300">
          <Activity className="w-4 h-4 text-amber-400" />
          <div>
            <span className="text-[9px] font-bold tracking-wider uppercase block text-slate-400">
              Binance Spot
            </span>
            <span className="font-mono font-extrabold text-xs text-white">
              WebSocket Real-Time
            </span>
          </div>
        </div>

        {/* Floating Toolbar for Drawing Mode */}
        {isDrawingMode && (
          <div className="absolute top-12 left-1/2 -translate-x-1/2 z-30 bg-slate-900/95 border border-amber-500/50 p-2 rounded-2xl shadow-2xl backdrop-blur-md flex items-center gap-2 text-xs text-white animate-in fade-in slide-in-from-top-2">
            <div className="flex items-center gap-1.5 px-2 py-1 bg-amber-500/20 text-amber-300 rounded-xl font-bold">
              <Pencil className="w-3.5 h-3.5" />
              <span>Modo Desenho Touch</span>
            </div>

            {/* Palette */}
            <div className="flex items-center gap-1 bg-slate-950 px-2 py-1 rounded-xl border border-slate-800">
              {['#facc15', '#38bdf8', '#f43f5e', '#10b981', '#ffffff'].map((c) => (
                <button
                  key={c}
                  onClick={() => setDrawingColor(c)}
                  style={{ backgroundColor: c }}
                  className={`w-4 h-4 rounded-full transition-all ${
                    drawingColor === c ? 'scale-125 ring-2 ring-white shadow-md' : 'opacity-60 hover:opacity-100'
                  }`}
                  title={`Cor ${c}`}
                />
              ))}
            </div>

            {/* Clear Button */}
            <button
              onClick={() => setDrawnLines([])}
              disabled={drawnLines.length === 0}
              className="bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 border border-rose-500/40 px-2.5 py-1 rounded-xl font-bold text-xs transition-all flex items-center gap-1 disabled:opacity-40 cursor-pointer"
              title="Remover todas as linhas de tendência desenhadas"
            >
              <Trash2 className="w-3.5 h-3.5 text-rose-400" />
              <span>Limpar ({drawnLines.length})</span>
            </button>

            {/* Close Drawing Mode */}
            <button
              onClick={() => setIsDrawingMode(false)}
              className="bg-slate-800 hover:bg-slate-700 text-slate-300 p-1.5 rounded-xl text-xs font-bold transition-all"
              title="Sair do Modo Desenho"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* SVG Price Chart with Mouse & Touch Event Support */}
        {isChartVisible ? (
          <svg 
            ref={svgRef}
            viewBox={`0 0 ${chartWidth} ${chartHeight}`} 
            className={`w-full h-auto overflow-visible touch-none ${isDrawingMode ? 'cursor-crosshair select-none touch-none' : ''}`}
            onMouseDown={handleMouseDown}
            onMouseMove={handleMouseMove}
            onMouseUp={handleMouseUp}
            onTouchStart={handleTouchStart}
            onTouchMove={handleTouchMove}
            onTouchEnd={handleTouchEnd}
          >
          {/* Grid lines */}
          <line x1={padding} y1={getY(indicators.bollinger.upper)} x2={chartWidth - padding} y2={getY(indicators.bollinger.upper)} stroke="#334155" strokeDasharray="3 3" strokeWidth="0.8" />
          <line x1={padding} y1={getY(indicators.bollinger.lower)} x2={chartWidth - padding} y2={getY(indicators.bollinger.lower)} stroke="#334155" strokeDasharray="3 3" strokeWidth="0.8" />
          <line x1={padding} y1={getY(indicators.support)} x2={chartWidth - padding} y2={getY(indicators.support)} stroke="#10b981" strokeDasharray="2 2" strokeWidth="1" />
          <line x1={padding} y1={getY(indicators.resistance)} x2={chartWidth - padding} y2={getY(indicators.resistance)} stroke="#ef4444" strokeDasharray="2 2" strokeWidth="1" />

          {/* User Price Alert Horizontal Line */}
          {alertEnabled && alertTargetPrice && (
            <g>
              <line 
                x1={padding} 
                y1={getY(alertTargetPrice)} 
                x2={chartWidth - padding} 
                y2={getY(alertTargetPrice)} 
                stroke="#f59e0b" 
                strokeDasharray="4 3" 
                strokeWidth="1.8" 
                className={isAlertTriggered ? 'animate-pulse stroke-amber-400' : ''}
              />
              <rect 
                x={chartWidth - padding - 65} 
                y={getY(alertTargetPrice) - 9} 
                width="65" 
                height="18" 
                fill="#f59e0b" 
                rx="4" 
              />
              <text 
                x={chartWidth - padding - 32} 
                y={getY(alertTargetPrice) + 3} 
                fill="#020617" 
                fontSize="8" 
                fontWeight="extrabold" 
                textAnchor="middle" 
                className="font-mono"
              >
                🔔 {alertTargetPrice.toFixed(5)}
              </text>
            </g>
          )}

          {/* Bollinger Bands Fill */}
          {showIndicators && (
            <path
              d={`M ${bollingerUpperPoints} L ${bollingerLowerPoints.split(' ').reverse().join(' ')} Z`}
              fill="#0ea5e9"
              fillOpacity="0.04"
            />
          )}

          {/* Moving Averages Overlay (SMA 20 & EMA 9) */}
          {showMovingAverages && (
            <>
              <polyline points={emaPoints} fill="none" stroke="#38bdf8" strokeWidth="1.8" opacity="0.9" strokeLinecap="round" />
              <polyline points={smaPoints} fill="none" stroke="#facc15" strokeWidth="1.8" opacity="0.9" strokeLinecap="round" />
            </>
          )}

          {/* Moving Averages Legend Badge Overlay */}
          {showMovingAverages && (
            <g transform={`translate(${padding + 5}, ${padding + 12})`}>
              <rect x="0" y="0" width="135" height="18" fill="#020617" fillOpacity="0.8" rx="4" stroke="#334155" strokeWidth="0.8" />
              <circle cx="10" cy="9" r="3" fill="#38bdf8" />
              <text x="17" y="12" fill="#38bdf8" fontSize="8" fontWeight="extrabold" className="font-mono">EMA 9</text>
              <circle cx="60" cy="9" r="3" fill="#facc15" />
              <text x="67" y="12" fill="#facc15" fontSize="8" fontWeight="extrabold" className="font-mono">SMA 20</text>
            </g>
          )}

          {/* Candlesticks */}
          {candles.map((c, i) => {
            const x = padding + i * stepX;
            const isBullish = c.close >= c.open;
            const color = isBullish ? '#10b981' : '#f43f5e';

            const yHigh = getY(c.high);
            const yLow = getY(c.low);
            const yOpen = getY(c.open);
            const yClose = getY(c.close);

            const bodyTop = Math.min(yOpen, yClose);
            const bodyHeight = Math.max(2, Math.abs(yOpen - yClose));
            const candleWidth = Math.max(3, stepX * 0.65);

            return (
              <g key={i}>
                {/* Wick */}
                <line x1={x} y1={yHigh} x2={x} y2={yLow} stroke={color} strokeWidth="1.2" />
                {/* Body */}
                <rect
                  x={x - candleWidth / 2}
                  y={bodyTop}
                  width={candleWidth}
                  height={bodyHeight}
                  fill={color}
                  rx="1"
                />
              </g>
            );
          })}

          {/* User Interactive Drawn Trend Lines */}
          {drawnLines.map((line) => (
            <line
              key={line.id}
              x1={line.x1}
              y1={line.y1}
              x2={line.x2}
              y2={line.y2}
              stroke={line.color}
              strokeWidth="2.5"
              strokeLinecap="round"
            />
          ))}

          {/* Active Dragging Line Preview */}
          {activeLine && (
            <line
              x1={activeLine.x1}
              y1={activeLine.y1}
              x2={activeLine.x2}
              y2={activeLine.y2}
              stroke={drawingColor}
              strokeWidth="2"
              strokeDasharray="3 3"
              strokeLinecap="round"
            />
          )}

          {/* Signal Indicator Arrow on latest candle */}
          {signal && lastCandle && (
            <g transform={`translate(${padding + (candles.length - 1) * stepX}, ${getY(lastCandle.close)})`}>
              <circle r="10" fill="#f59e0b" fillOpacity="0.25" />
              <circle r="7" fill="#f59e0b" />
              <text y="3" textAnchor="middle" fill="#020617" fontSize="9" fontWeight="bold">
                ▲
              </text>
            </g>
          )}
        </svg>
        ) : (
          <div className="h-[200px] w-full flex flex-col items-center justify-center bg-slate-950/80 rounded-xl border border-slate-800/80 text-slate-500 font-mono text-xs gap-2">
            <Activity className="w-5 h-5 text-amber-500 animate-spin" />
            <span>Gráfico em espera (Otimização de Desempenho)...</span>
          </div>
        )}

        {/* Volume Histogram Sub-Chart View */}
        {showVolumeHistogram && (
          <div className="mt-2 pt-2 border-t border-slate-800 bg-slate-900/60 p-2.5 rounded-xl border border-slate-800/80">
            <div className="flex items-center justify-between mb-1 text-[11px]">
              <div className="flex items-center gap-1.5">
                <BarChart3 className="w-3.5 h-3.5 text-teal-400" />
                <span className="font-bold text-slate-300">Volume de Negociação</span>
                <span className="text-[10px] text-teal-400 font-mono font-bold bg-teal-500/10 px-1.5 py-0.5 rounded border border-teal-500/20">
                  Relativo
                </span>
              </div>
              <div className="font-mono text-xs font-bold text-slate-300">
                <span className="text-slate-400">Vol Atual: </span>
                <span className="text-teal-400">{currentVolume.toLocaleString()}</span>
              </div>
            </div>

            <div className="relative">
              <svg viewBox={`0 0 ${chartWidth} ${volHeight}`} className="w-full h-[40px] overflow-visible">
                {candles.map((c, i) => {
                  const x = padding + i * stepX;
                  const isBullish = c.close >= c.open;
                  const color = isBullish ? '#10b981' : '#f43f5e';
                  const h = getVolYHeight(c.volume || 1000);
                  const y = volHeight - volPadding - h;
                  const barWidth = Math.max(2, stepX * 0.6);

                  return (
                    <rect
                      key={i}
                      x={x - barWidth / 2}
                      y={y}
                      width={barWidth}
                      height={h}
                      fill={color}
                      opacity={0.8}
                      rx="0.5"
                    />
                  );
                })}
              </svg>
            </div>
          </div>
        )}

        {/* Real-Time RSI Sub-Chart Indicator View */}
        <div className="mt-2 pt-2 border-t border-slate-800 bg-slate-900/60 p-2.5 rounded-xl border border-slate-800/80">
          <div className="flex items-center justify-between mb-1 text-[11px]">
            <div className="flex items-center gap-2">
              <Layers className="w-3.5 h-3.5 text-sky-400" />
              <span className="font-bold text-slate-300">Sub-Gráfico RSI (14)</span>
              <span className={`px-2 py-0.5 rounded text-[10px] font-extrabold ${
                isRsiOversold 
                  ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30' 
                  : isRsiOverbought 
                  ? 'bg-rose-500/20 text-rose-400 border border-rose-500/30' 
                  : 'bg-slate-800 text-slate-400'
              }`}>
                {isRsiOversold ? 'SOBREVENDA (COMPRA ⬆️)' : isRsiOverbought ? 'SOBRECOMPRA (VENDA ⬇️)' : 'NEUTRO'}
              </span>
            </div>

            <div className="font-mono text-xs font-bold">
              <span className="text-slate-400">RSI: </span>
              <span className={isRsiOversold ? 'text-emerald-400' : isRsiOverbought ? 'text-rose-400' : 'text-sky-400'}>
                {currentRsi}
              </span>
            </div>
          </div>

          {/* Dedicated RSI Sub-Chart SVG */}
          <div className="relative">
            <svg 
              viewBox={`0 0 ${chartWidth} ${rsiHeight}`} 
              className="w-full h-[60px] overflow-visible"
            >
              {/* Overbought (70) Line */}
              <line x1={padding} y1={getRsiY(70)} x2={chartWidth - padding} y2={getRsiY(70)} stroke="#f43f5e" strokeDasharray="2 2" strokeWidth="0.8" opacity="0.6" />
              <text x={chartWidth - padding + 2} y={getRsiY(70) + 3} fill="#f43f5e" fontSize="7" fontWeight="bold">70</text>

              {/* Middle (50) Line */}
              <line x1={padding} y1={getRsiY(50)} x2={chartWidth - padding} y2={getRsiY(50)} stroke="#64748b" strokeDasharray="3 3" strokeWidth="0.6" opacity="0.5" />

              {/* Oversold (30) Line */}
              <line x1={padding} y1={getRsiY(30)} x2={chartWidth - padding} y2={getRsiY(30)} stroke="#10b981" strokeDasharray="2 2" strokeWidth="0.8" opacity="0.6" />
              <text x={chartWidth - padding + 2} y={getRsiY(30) + 3} fill="#10b981" fontSize="7" fontWeight="bold">30</text>

              {/* RSI Oscillating Line */}
              <polyline
                points={rsiPolylinePoints}
                fill="none"
                stroke={isRsiOversold ? '#10b981' : isRsiOverbought ? '#f43f5e' : '#38bdf8'}
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              />

              {/* Current RSI Endpoint Pulse Dot */}
              {rsiValues.length > 0 && (
                <g transform={`translate(${padding + (rsiValues.length - 1) * stepX}, ${getRsiY(currentRsi)})`}>
                  <circle r="4" fill={isRsiOversold ? '#10b981' : isRsiOverbought ? '#f43f5e' : '#38bdf8'} className="animate-pulse" />
                </g>
              )}
            </svg>
          </div>

          {/* Quick Indicator Readout Footer */}
          <div className="flex items-center justify-between text-[10px] text-slate-400 font-mono mt-1 pt-1 border-t border-slate-800/60">
            <span className="text-sky-400">EMA9: {indicators.ema9.toFixed(4)}</span>
            <span className="text-amber-400">SMA20: {indicators.sma20.toFixed(4)}</span>
            <span className="text-slate-400">SUP: {indicators.support.toFixed(4)} | RES: {indicators.resistance.toFixed(4)}</span>
          </div>
        </div>

      </div>

      {/* Active Signal Banner Overlaid */}
      <div className="p-4 border-t transition-all bg-slate-900 border-slate-800">

        {signal ? (
          <div className="space-y-3">
            
            <div className="flex items-center justify-between flex-wrap gap-2">
              
              {/* Binance Spot Compra Badge */}
              <div className="flex items-center gap-2">
                <div className="bg-amber-500/20 text-amber-300 border border-amber-500/40 px-3 py-1.5 rounded-xl font-bold text-xs sm:text-sm flex items-center gap-1.5">
                  <ArrowUpRight className="w-4 h-4 text-amber-400 stroke-[2.5]" />
                  <span>COMPRA SPOT</span>
                </div>

                {/* Confluence Score Display */}
                <div className="bg-slate-800 border border-slate-700 text-slate-200 font-extrabold text-xs px-2.5 py-1 rounded-lg font-mono">
                  Score {signal.confluenceScore}/100
                </div>
              </div>

            </div>

            {/* Fixed Disclaimer Box near Score */}
            <div className="bg-amber-500/10 border border-amber-500/30 p-2 rounded-lg flex items-start gap-1.5 text-[10px] text-amber-300/90 leading-tight">
              <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
              <span>
                <strong>Aviso:</strong> Score de Confluência indica alinhamento técnico entre indicadores, não probabilidade de acerto. Sempre defina seu próprio risco.
              </span>
            </div>

            {/* Signal Levels & Timing */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs font-mono">
              <div className="bg-slate-900/80 p-2 rounded-lg border border-slate-800">
                <span className="text-slate-400 text-[10px] block font-sans">Preço de Entrada</span>
                <span className="font-bold text-white">${signal.entryPrice ? signal.entryPrice.toLocaleString('en-US') : '-'}</span>
              </div>
              <div className="bg-slate-900/80 p-2 rounded-lg border border-slate-800">
                <span className="text-rose-400 text-[10px] block font-sans">Stop Loss (-1.5×ATR)</span>
                <span className="font-bold text-rose-400">${signal.stopLoss ? signal.stopLoss.toLocaleString('en-US') : '-'}</span>
              </div>
              <div className="bg-slate-900/80 p-2 rounded-lg border border-slate-800">
                <span className="text-emerald-400 text-[10px] block font-sans">Take Profit (+2×ATR)</span>
                <span className="font-bold text-emerald-400">${signal.takeProfit ? signal.takeProfit.toLocaleString('en-US') : '-'}</span>
              </div>
            </div>

            {/* Confirmed Technical Factors */}
            {signal.indicatorsConfirmed && signal.indicatorsConfirmed.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {signal.indicatorsConfirmed.map((factor, idx) => (
                  <span 
                    key={idx}
                    className="text-[9px] font-bold px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/30"
                  >
                    ✓ {factor}
                  </span>
                ))}
              </div>
            )}

            <p className="text-[11px] text-slate-300 italic bg-slate-900/60 p-2 rounded-lg border border-slate-800/80">
              "{signal.reasoning}"
            </p>

            {/* Quick Action Bar for Signal */}
            {onOpenBacktest && (
              <div className="pt-1 flex items-center justify-between gap-2">
                <button
                  onClick={() => onOpenBacktest(signal)}
                  className="w-full py-1.5 px-3 rounded-lg bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 border border-amber-500/30 text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer"
                  title="Executar Backtest em Dados Reais da Binance"
                >
                  <BarChart3 className="w-3.5 h-3.5 text-amber-400" />
                  <span>Executar Backtest Real Binance</span>
                </button>
              </div>
            )}

          </div>
        ) : (
          <div className="text-center py-2 text-slate-400 text-xs flex items-center justify-center gap-2">
            <Activity className="w-4 h-4 text-emerald-400 animate-spin" />
            <span>Analisando klines e calculando Score de Confluência Spot...</span>
          </div>
        )}
      </div>

    </div>
  );
};


