import React, { useState, useEffect } from 'react';
import { SalesService, formatCurrency, formatDate } from '../../services/sales.service';
import { printBridgeService } from '../../services/printBridge.service';

const salesService = new SalesService();

function ReprintTicketButton({ saleId }) {
  const [status, setStatus] = useState('idle');
  const [error, setError] = useState(null);

  const handleClick = async () => {
    setStatus('loading');
    setError(null);
    // Reprint is typically for a customer who lost their copy, so print one ticket.
    // The cashier can press the button twice if both copies are needed again.
    const result = await printBridgeService.printTicket(saleId, { copies: 1 });
    if (result.ok) {
      setStatus('success');
      setTimeout(() => setStatus('idle'), 2000);
    } else {
      setStatus('error');
      setError(result.error || 'No se pudo imprimir.');
      setTimeout(() => setStatus('idle'), 4000);
    }
  };

  const label = {
    idle: 'Reimprimir',
    loading: 'Imprimiendo…',
    success: 'Impreso',
    error: 'Reintentar',
  }[status];

  const colorClass = {
    idle: 'text-blue-600 hover:text-blue-900',
    loading: 'text-gray-400',
    success: 'text-green-600',
    error: 'text-red-600 hover:text-red-900',
  }[status];

  return (
    <button
      onClick={handleClick}
      disabled={status === 'loading'}
      className={colorClass}
      title={status === 'error' ? error : 'Reimprimir ticket en la impresora'}
    >
      {label}
    </button>
  );
}

export default function HistorialVentas() {
  const [sales, setSales] = useState([]);
  const [loading, setLoading] = useState(true);
  const [stats, setStats] = useState({
    todaySales: 0,
    todayAmount: 0,
    weekSales: 0,
    weekAmount: 0,
    averageSale: 0
  });
  // Estos nombres van tal cual a la query del API, que lee las fechas como
  // start_date / end_date. Escritos en camelCase los ignoraba en silencio y
  // el historial salía sin filtrar.
  const [filters, setFilters] = useState({
    start_date: '',
    end_date: '',
    payment_method: '',
    page: 1,
    limit: 20
  });
  const [totalVentas, setTotalVentas] = useState(0);
  const [selectedSale, setSelectedSale] = useState(null);
  const [showModal, setShowModal] = useState(false);

  useEffect(() => {
    loadSales();
    loadStats();
  }, [filters]);

  const loadSales = async () => {
    setLoading(true);
    try {
      const response = await salesService.getSales(filters);
      setSales(response.sales);
      setTotalVentas(response.total || 0);
    } catch (error) {
      console.error('Error al cargar ventas:', error);
    } finally {
      setLoading(false);
    }
  };

  const loadStats = async () => {
    try {
      const stats = await salesService.getSalesStats();
      setStats(stats);
    } catch (error) {
      console.error('Error al cargar estadísticas:', error);
    }
  };

  const viewSaleDetails = async (saleId) => {
    try {
      const sale = await salesService.getSaleById(saleId);
      if (sale) {
        setSelectedSale(sale);
        setShowModal(true);
      }
    } catch (error) {
      console.error('Error al cargar detalles de venta:', error);
    }
  };

  const handleFilterChange = (field, value) => {
    setFilters({ ...filters, [field]: value, page: 1 });
  };

  return (
    <div className="space-y-6">
      {/* Estadísticas */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <div className="bg-white p-4 rounded-lg shadow">
          <p className="text-sm text-gray-600">Ventas Hoy</p>
          <p className="text-2xl font-bold text-gray-900">{stats.todaySales}</p>
          <p className="text-sm text-green-600">{formatCurrency(stats.todayAmount)}</p>
        </div>
        <div className="bg-white p-4 rounded-lg shadow">
          <p className="text-sm text-gray-600">Ventas Semana</p>
          <p className="text-2xl font-bold text-gray-900">{stats.weekSales}</p>
          <p className="text-sm text-green-600">{formatCurrency(stats.weekAmount)}</p>
        </div>
        <div className="bg-white p-4 rounded-lg shadow">
          <p className="text-sm text-gray-600">Ticket Promedio</p>
          <p className="text-2xl font-bold text-gray-900">{formatCurrency(stats.averageSale)}</p>
        </div>
        <div className="bg-white p-4 rounded-lg shadow">
          <p className="text-sm text-gray-600">Total Ventas</p>
          <p className="text-2xl font-bold text-gray-900">{totalVentas}</p>
          <p className="text-xs text-gray-500">con los filtros actuales</p>
        </div>
      </div>

      {/* Filtros */}
      <div className="bg-white p-4 rounded-lg shadow">
        <h3 className="font-semibold mb-4">Filtros</h3>
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">
              Fecha Inicio
            </label>
            <input
              type="date"
              value={filters.start_date}
              onChange={(e) => handleFilterChange('start_date', e.target.value)}
              className="w-full p-2 border border-gray-300 rounded"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">
              Fecha Fin
            </label>
            <input
              type="date"
              value={filters.end_date}
              onChange={(e) => handleFilterChange('end_date', e.target.value)}
              className="w-full p-2 border border-gray-300 rounded"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">
              Método de Pago
            </label>
            <select
              value={filters.payment_method}
              onChange={(e) => handleFilterChange('payment_method', e.target.value)}
              className="w-full p-2 border border-gray-300 rounded"
            >
              <option value="">Todos</option>
              <option value="efectivo">Efectivo</option>
              <option value="tarjeta">Tarjeta</option>
              <option value="transferencia">Transferencia</option>
              <option value="mixto">Mixto</option>
            </select>
          </div>
          <div className="flex items-end">
            <button
              onClick={() => setFilters({
                start_date: '',
                end_date: '',
                payment_method: '',
                page: 1,
                limit: 20
              })}
              className="w-full p-2 bg-gray-200 text-gray-700 rounded hover:bg-gray-300"
            >
              Limpiar Filtros
            </button>
          </div>
        </div>
      </div>

      {/* Tabla de ventas */}
      <div className="bg-white rounded-lg shadow overflow-hidden">
        <table className="min-w-full divide-y divide-gray-200">
          <thead className="bg-gray-50">
            <tr>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                ID
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Fecha
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Cliente
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Total
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Pago
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Acciones
              </th>
            </tr>
          </thead>
          <tbody className="bg-white divide-y divide-gray-200">
            {loading ? (
              <tr>
                <td colSpan="6" className="px-6 py-4 text-center text-gray-500">
                  Cargando ventas...
                </td>
              </tr>
            ) : sales.length === 0 ? (
              <tr>
                <td colSpan="6" className="px-6 py-4 text-center text-gray-500">
                  No se encontraron ventas
                </td>
              </tr>
            ) : (
              sales.map(sale => (
                <tr key={sale.id}>
                  <td className="px-6 py-4 whitespace-nowrap text-sm font-medium text-gray-900">
                    #{sale.id}
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                    {formatDate(sale.sale_date)}
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                    {sale.client_name || 'Cliente Ocasional'}
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-sm font-medium text-gray-900">
                    {formatCurrency(sale.total_amount)}
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap">
                    <span className={`px-2 py-1 text-xs rounded-full ${
                      sale.payment_method === 'efectivo' ? 'bg-green-100 text-green-800' :
                      sale.payment_method === 'tarjeta' ? 'bg-blue-100 text-blue-800' :
                      sale.payment_method === 'transferencia' ? 'bg-purple-100 text-purple-800' :
                      'bg-yellow-100 text-yellow-800'
                    }`}>
                      {sale.payment_method}
                    </span>
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-sm font-medium">
                    <div className="flex items-center space-x-3">
                      <button
                        onClick={() => viewSaleDetails(sale.id)}
                        className="text-indigo-600 hover:text-indigo-900"
                      >
                        Ver detalles
                      </button>
                      <ReprintTicketButton saleId={sale.id} />
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>

        {totalVentas > 0 && (
          <div className="flex items-center justify-between px-6 py-3 bg-gray-50 border-t border-gray-200">
            <p className="text-sm text-gray-600">
              Mostrando{' '}
              <span className="font-medium">
                {(filters.page - 1) * filters.limit + 1}&ndash;
                {Math.min(filters.page * filters.limit, totalVentas)}
              </span>{' '}
              de <span className="font-medium">{totalVentas}</span> ventas
            </p>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setFilters({ ...filters, page: filters.page - 1 })}
                disabled={filters.page <= 1 || loading}
                className="px-3 py-1 border border-gray-300 rounded text-sm disabled:opacity-40 disabled:cursor-not-allowed hover:bg-white"
              >
                &larr; Anteriores
              </button>
              <span className="text-sm text-gray-600">
                P&aacute;gina {filters.page} de {Math.max(1, Math.ceil(totalVentas / filters.limit))}
              </span>
              <button
                onClick={() => setFilters({ ...filters, page: filters.page + 1 })}
                disabled={filters.page * filters.limit >= totalVentas || loading}
                className="px-3 py-1 border border-gray-300 rounded text-sm disabled:opacity-40 disabled:cursor-not-allowed hover:bg-white"
              >
                Siguientes &rarr;
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Modal de detalles */}
      {showModal && selectedSale && (
        <div className="fixed inset-0 bg-gray-500 bg-opacity-75 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-lg p-6 max-w-2xl w-full max-h-[90vh] overflow-y-auto">
            <div className="flex justify-between items-start mb-4">
              <h3 className="text-lg font-semibold">Detalle de Venta #{selectedSale.id}</h3>
              <div className="flex items-center gap-3">
                <span className="px-3 py-1 border border-blue-600 rounded text-sm font-medium">
                  <ReprintTicketButton saleId={selectedSale.id} />
                </span>
                <button
                  onClick={() => {
                    setShowModal(false);
                    setSelectedSale(null);
                  }}
                  className="text-gray-400 hover:text-gray-500"
                >
                  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>
            </div>

            <div className="space-y-4">
              {/* Información general */}
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <p className="text-sm text-gray-600">Fecha</p>
                  <p className="font-medium">{formatDate(selectedSale.sale_date)}</p>
                </div>
                <div>
                  <p className="text-sm text-gray-600">Cliente</p>
                  <p className="font-medium">{selectedSale.client_name || 'Cliente Ocasional'}</p>
                </div>
                <div>
                  <p className="text-sm text-gray-600">Vendedor</p>
                  <p className="font-medium">
                    {selectedSale.user?.first_name} {selectedSale.user?.last_name}
                  </p>
                </div>
                <div>
                  <p className="text-sm text-gray-600">Total</p>
                  {(Number(selectedSale.discount_amount) > 0 || Number(selectedSale.tax_amount) > 0) && (
                    <div className="text-xs mb-1">
                      {/* El subtotal se reconstruye desde el total: hay que
                          quitarle el IVA que se le sumó y devolverle el
                          descuento que se le restó. */}
                      <div className="text-gray-500">
                        Subtotal: {formatCurrency(
                          Number(selectedSale.total_amount)
                          - (Number(selectedSale.tax_amount) || 0)
                          + (Number(selectedSale.discount_amount) || 0)
                        )}
                      </div>
                      {Number(selectedSale.discount_amount) > 0 && (
                        <div className="text-red-600">
                          Descuento{selectedSale.discount_type === 'percentage' ? ` (${Number(selectedSale.discount_value)}%)` : ''}: -{formatCurrency(selectedSale.discount_amount)}
                        </div>
                      )}
                      {Number(selectedSale.tax_amount) > 0 && (
                        <div className="text-gray-700">
                          IVA ({Number(selectedSale.tax_rate)}%): +{formatCurrency(selectedSale.tax_amount)}
                        </div>
                      )}
                    </div>
                  )}
                  <p className="font-medium text-lg text-green-600">
                    {formatCurrency(selectedSale.total_amount)}
                  </p>
                  {selectedSale.change_given !== null && selectedSale.change_given !== undefined && (
                    <div className="text-xs mt-1 text-gray-600">
                      <div>Efectivo recibido: {formatCurrency(selectedSale.cash_received)}</div>
                      <div className="text-green-700 font-medium">
                        Cambio: {formatCurrency(selectedSale.change_given)}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Productos */}
              {selectedSale.items && selectedSale.items.length > 0 && (
                <div>
                  <h4 className="font-medium mb-2">Productos</h4>
                  <table className="w-full text-sm">
                    <thead className="bg-gray-50">
                      <tr>
                        <th className="px-3 py-2 text-left">Producto</th>
                        <th className="px-3 py-2 text-center">Cantidad</th>
                        <th className="px-3 py-2 text-right">Precio Unit.</th>
                        <th className="px-3 py-2 text-right">Total</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-200">
                      {selectedSale.items.map((item, index) => (
                        <tr key={index}>
                          {/* El SKU solo no le dice nada al cliente ni a quien
                              atiende: el renglón lleva la descripción y el SKU
                              debajo, como en el ticket impreso. */}
                          <td className="px-3 py-2">
                            <div className="font-medium text-gray-900">
                              {item.description || item.product_info?.subcategory_name || 'Artículo'}
                            </div>
                            <div className="text-xs text-gray-500 font-mono">{item.inventario_id}</div>
                          </td>
                          <td className="px-3 py-2 text-center">{item.quantity_sold}</td>
                          <td className="px-3 py-2 text-right">{formatCurrency(item.unit_price)}</td>
                          <td className="px-3 py-2 text-right">{formatCurrency(item.total_price)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Método de pago */}
              {selectedSale.payment_method === 'mixto' && selectedSale.payment_details && (
                <div>
                  <h4 className="font-medium mb-2">Detalles de Pago</h4>
                  <div className="bg-gray-50 p-3 rounded space-y-1">
                    {selectedSale.payment_details.map((detail, index) => (
                      <div key={index} className="flex justify-between">
                        <span className="capitalize">{detail.payment_method}:</span>
                        <span>{formatCurrency(detail.amount)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}